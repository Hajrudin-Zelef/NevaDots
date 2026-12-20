/**
 * Questions de suivi sous la dernière réponse : trois boutons compacts,
 * navigation clavier native, aucun rendu pendant un tour ou sans liste.
 */
export function FollowUps({
  suggestions,
  running = false,
  onPick,
}: {
  suggestions?: string[];
  running?: boolean;
  onPick: (text: string) => void;
}) {
  if (running || !suggestions?.length) return null;
  return (
    <div className="followups" role="group" aria-label="Questions de suivi">
      {suggestions.map((suggestion, index) => (
        <button
          key={`${index}-${suggestion}`}
          type="button"
          className="followup-question"
          onClick={() => onPick(suggestion)}
        >
          {suggestion}
        </button>
      ))}
    </div>
  );
}
