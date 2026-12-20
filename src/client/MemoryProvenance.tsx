import type { Memory, ProjectMemory } from '../shared/types';

export function memorySourceLabel(source?: Memory['source']): string {
  if (source === 'explicit') return 'Déclaration utilisateur';
  if (source === 'extracted') return 'Extraction de tour';
  return 'Saisie manuelle';
}

/** Provenance lisible d'un fait : scope éventuel, type, date et fil/message. */
export function MemoryProvenance({
  memory,
  scopeLabel,
}: {
  memory: Memory | ProjectMemory;
  scopeLabel?: string;
}) {
  const date = new Date(memory.createdAt).toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  const isProject = 'scopeType' in memory;
  const scopeText = isProject
    ? `${memory.scopeType === 'space' ? 'Espace' : 'Dot'}${scopeLabel ? ` ${scopeLabel}` : ''}`
    : '';
  const parts = [
    ...(isProject ? [scopeText] : []),
    memorySourceLabel(memory.source),
    date,
  ];
  if (memory.threadId) parts.push(`fil ${memory.threadId.slice(0, 8)}`);
  if (memory.messageId) parts.push(`message ${memory.messageId.slice(0, 8)}`);
  const title = [
    ...(isProject ? [scopeText] : []),
    memorySourceLabel(memory.source),
    new Date(memory.createdAt).toLocaleString('fr-FR'),
    memory.threadId ? `fil ${memory.threadId}` : '',
    memory.messageId ? `message ${memory.messageId}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <small className="memory-provenance" title={title}>
      {parts.join(' · ')}
    </small>
  );
}
