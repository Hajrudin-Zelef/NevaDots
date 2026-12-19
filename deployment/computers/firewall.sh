#!/bin/sh
# Restreint les ordinateurs des Dots (conteneurs sur le bridge Docker par
# défaut, docker0) à l'Internet public : aucune destination non-publique
# (LAN, hôte, autres conteneurs, métadonnées).
#
# Contexte 102 (app systemd sur l'hôte) : COMPUTER_NETWORK reste VIDE — le
# superviseur publie alors chaque ordinateur sur 127.0.0.1:<port>, ce dont
# l'app hôte a besoin (un réseau dédié désactiverait les ports publiés).
# Les ordinateurs partagent donc docker0 (172.17.0.0/16).
#
# PRÉREQUIS : docker0 ne doit contenir QUE des conteneurs `opendots-computer-*`.
# Le script refuse de s'appliquer sinon (COMPUTER_ALLOW_SHARED_BRIDGE=1 pour
# assumer que les autres conteneurs du bridge seront filtrés aussi).
#
# DNS : sur le bridge par défaut, les conteneurs n'ont pas le DNS interne
# Docker (127.0.0.11) et interrogent directement les nameservers de l'hôte.
# Le script lit /etc/resolv.conf (ou COMPUTER_DNS_SERVERS) et autorise le
# port 53 UDP/TCP vers ces résolveurs AVANT les DROP. Alternative : mettre
# des DNS publics dans /etc/docker/daemon.json ("dns") et recréer les Dots.
#
# La règle ne cible que les connexions NEW : les réponses des conteneurs
# (ESTABLISHED/RELATED) vers l'app ou le superviseur passent toujours.
#
# Usage (root) : firewall.sh apply|remove|status
# Env :
#   COMPUTER_SUBNET=172.17.0.0/16
#   COMPUTER_NAMESPACE=opendots
#   COMPUTER_DNS_SERVERS="1.1.1.1 8.8.8.8"   (défaut : /etc/resolv.conf)
#   COMPUTER_ALLOW_SHARED_BRIDGE=1           (défaut : refus si non-Dot)
set -eu

SUBNET="${COMPUTER_SUBNET:-172.17.0.0/16}"
NAMESPACE="${COMPUTER_NAMESPACE:-opendots}"
FWD_CHAIN="NEVADOTS-COMPUTERS-FWD"
IN_CHAIN="NEVADOTS-COMPUTERS-IN"
IPT="iptables -w"

# Miroir de `isPublicAddress` (src/server/net-security.ts) : tout le reste
# est considéré non-public et bloqué en destination.
BLOCKED_RANGES="0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 192.168.0.0/16 192.31.196.0/24 192.52.193.0/24 192.88.99.0/24 192.175.48.0/24 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4"

die() {
  printf 'opendots-computers-firewall: %s\n' "$*" >&2
  exit 1
}

valid_ipv4() {
  oldifs=$IFS
  IFS=.
  # shellcheck disable=SC2086
  set -- $1
  IFS=$oldifs
  [ "$#" -eq 4 ] || return 1
  for octet in "$@"; do
    case "$octet" in '' | *[!0-9]*) return 1 ;; esac
    [ "${#octet}" -le 3 ] || return 1
    [ "$octet" -le 255 ] || return 1
  done
  return 0
}

validate_subnet() {
  case "$SUBNET" in
    */*) ;;
    *) die "COMPUTER_SUBNET doit être un CIDR IPv4 (ex. 172.17.0.0/16)." ;;
  esac
  ip="${SUBNET%/*}"
  pfx="${SUBNET#*/}"
  case "$pfx" in '' | *[!0-9]*) die "COMPUTER_SUBNET invalide : $SUBNET" ;; esac
  if [ "$pfx" -lt 1 ] || [ "$pfx" -gt 32 ]; then
    die "COMPUTER_SUBNET invalide : $SUBNET"
  fi
  valid_ipv4 "$ip" || die "COMPUTER_SUBNET invalide : $SUBNET"
  [ "$SUBNET" != "0.0.0.0/0" ] || die "COMPUTER_SUBNET ne peut pas être 0.0.0.0/0."
}

nameservers() {
  if [ -n "${COMPUTER_DNS_SERVERS:-}" ]; then
    printf '%s\n' "$COMPUTER_DNS_SERVERS" | tr ' ' '\n'
  else
    awk '/^[[:space:]]*nameserver[[:space:]]+/ { print $2 }' /etc/resolv.conf 2>/dev/null || true
  fi
}

wait_docker_user() {
  tries=0
  until $IPT -S DOCKER-USER >/dev/null 2>&1; do
    tries=$((tries + 1))
    [ "$tries" -le 30 ] || die "chaîne DOCKER-USER absente (Docker inactif ?)."
    sleep 1
  done
}

check_bridge_exclusive() {
  [ "${COMPUTER_ALLOW_SHARED_BRIDGE:-0}" = "1" ] && return 0
  command -v docker >/dev/null 2>&1 ||
    die "docker introuvable : impossible de vérifier docker0 (COMPUTER_ALLOW_SHARED_BRIDGE=1 pour passer outre)."
  names="$(docker network inspect bridge --format '{{range .Containers}}{{.Name}} {{end}}' 2>/dev/null)" ||
    die "docker network inspect bridge impossible — Docker démarre-t-il ? (COMPUTER_ALLOW_SHARED_BRIDGE=1 pour passer outre)."
  for name in $names; do
    case "$name" in
      "$NAMESPACE"-computer-*) ;;
      *)
        die "conteneur non-Dot sur docker0 : $name — déplacez-le sur un autre réseau (ou COMPUTER_ALLOW_SHARED_BRIDGE=1 pour accepter qu'il soit filtré aussi)."
        ;;
    esac
  done
}

add_dns_allow() {
  chain="$1"
  for ns in $(nameservers); do
    valid_ipv4 "$ns" || continue
    $IPT -A "$chain" -s "$SUBNET" -d "$ns" -m conntrack --ctstate NEW -p udp --dport 53 -j ACCEPT
    $IPT -A "$chain" -s "$SUBNET" -d "$ns" -m conntrack --ctstate NEW -p tcp --dport 53 -j ACCEPT
  done
}

apply() {
  validate_subnet
  wait_docker_user
  check_bridge_exclusive
  for chain in "$FWD_CHAIN" "$IN_CHAIN"; do
    $IPT -N "$chain" 2>/dev/null || true
    $IPT -F "$chain"
  done
  # DNS d'abord : un résolveur privé doit rester joignable avant les DROP.
  add_dns_allow "$FWD_CHAIN"
  for net in $BLOCKED_RANGES; do
    $IPT -A "$FWD_CHAIN" -s "$SUBNET" -m conntrack --ctstate NEW -d "$net" -j DROP
  done
  add_dns_allow "$IN_CHAIN"
  $IPT -A "$IN_CHAIN" -s "$SUBNET" -m conntrack --ctstate NEW -j DROP
  $IPT -C DOCKER-USER -j "$FWD_CHAIN" 2>/dev/null || $IPT -I DOCKER-USER 1 -j "$FWD_CHAIN"
  $IPT -C INPUT -j "$IN_CHAIN" 2>/dev/null || $IPT -I INPUT 1 -j "$IN_CHAIN"
  printf 'opendots-computers-firewall: actif pour %s (non-public bloqué, DNS autorisé)\n' "$SUBNET"
}

remove() {
  for parent in DOCKER-USER INPUT; do
    if [ "$parent" = "DOCKER-USER" ]; then chain="$FWD_CHAIN"; else chain="$IN_CHAIN"; fi
    while $IPT -C "$parent" -j "$chain" 2>/dev/null; do
      $IPT -D "$parent" -j "$chain" || break
    done
  done
  for chain in "$FWD_CHAIN" "$IN_CHAIN"; do
    $IPT -F "$chain" 2>/dev/null || true
    $IPT -X "$chain" 2>/dev/null || true
  done
  printf 'opendots-computers-firewall: règles retirées\n'
}

status() {
  for chain in "$FWD_CHAIN" "$IN_CHAIN"; do
    printf -- '--- %s\n' "$chain"
    $IPT -S "$chain" 2>/dev/null || printf '(absente)\n'
  done
}

[ "$(id -u)" -eq 0 ] || die "root requis (sudo)."
case "${1:-apply}" in
  apply) apply ;;
  remove) remove ;;
  status) status ;;
  *) die "usage: $0 apply|remove|status" ;;
esac
