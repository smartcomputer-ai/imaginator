import { useMemo, useState } from 'react';
import type { ModelInfo } from '@imaginator/core';
import { useModels } from '@/api/queries';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

/** Who makes the model: `openrouter/google/gemini-3-pro-image` and `openai/gpt-image-2.6-flare` name it before the last slash. */
function makerOf(id: string): string {
  return id.split('/').at(-2) ?? id;
}

/** Every model, by maker. Models that are not recommended only show up in a search. */
export function ModelPicker({ value, onChange }: { value: string | undefined; onChange: (model: ModelInfo) => void }) {
  const models = useModels();
  const [query, setQuery] = useState('');
  const groups = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const map = new Map<string, ModelInfo[]>();
    for (const m of models.data?.models ?? []) {
      const text = `${m.id} ${m.name}`.toLowerCase();
      if (words.length ? !words.every((w) => text.includes(w)) : m.notRecommended !== undefined) continue;
      map.set(makerOf(m.id), [...(map.get(makerOf(m.id)) ?? []), m]);
    }
    return [...map].sort(([a], [b]) => a.localeCompare(b));
  }, [models.data, query]);

  return (
    <div className="flex h-[60vh] flex-col rounded-md border">
      <Input className="rounded-b-none border-0 border-b shadow-none focus-visible:ring-0" autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search models" aria-label="Search models" />
      <div className="min-h-0 flex-1 overflow-auto">
        {models.isLoading && (
          <div className="flex justify-center p-6">
            <Spinner />
          </div>
        )}
        {(models.error ?? models.data?.problem) && <p className="border-b p-2 text-xs text-destructive">{models.error?.message ?? models.data?.problem}</p>}
        {!models.isLoading && groups.length === 0 && <p className="p-3 text-sm text-muted-foreground">{query ? 'No model matches.' : 'No models yet.'}</p>}
        {groups.map(([maker, list]) => (
          <div key={maker}>
            <div className="sticky top-0 border-b bg-muted px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{maker}</div>
            {list.map((m) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={value === m.id}
                className={cn('flex w-full flex-col gap-0.5 border-b px-2 py-1.5 text-left hover:bg-accent/60 cursor-pointer', value === m.id && 'bg-accent')}
                onClick={() => onChange(m)}
              >
                <span className="font-medium">{m.name}</span>
                <span className="font-mono text-[11px] text-muted-foreground">{m.id}</span>
                {m.description && <span className="text-xs text-muted-foreground">{m.description}</span>}
                {m.notRecommended && <span className="text-xs text-amber-700 dark:text-amber-300">Not recommended. {m.notRecommended}</span>}
                <span className="flex flex-wrap gap-1">
                  {m.capabilities.inputRoles.length === 0 && <Badge variant="outline">text only</Badge>}
                  {m.capabilities.inputRoles.includes('mask') && <Badge variant="outline">masks</Badge>}
                  {m.capabilities.commonKeys.includes('seed') && <Badge variant="outline">seed</Badge>}
                  {m.capabilities.count > 1 && <Badge variant="outline">up to {m.capabilities.count} at once</Badge>}
                  {m.kind === 'video' && <Badge variant="violet">video</Badge>}
                </span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
