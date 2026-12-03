/**
 * One colour map for status chips (META's statuses use it too). A status maps to a
 * tone; `styles.css` defines one `.tone-<tone>` class per tone. Unknown values get `neutral`.
 */
export const TONES = ['neutral', 'grey', 'blue', 'green', 'amber', 'purple', 'done', 'archived'] as const;
export type Tone = (typeof TONES)[number];

/** Jira's `statusCategory.key`, as Jira itself colours it: to do grey, in progress blue, done green. */
export const JIRA_CATEGORY_TONE: Readonly<Record<string, Tone>> = {
  new: 'grey',
  indeterminate: 'blue',
  done: 'green',
};

/** Every META project status (orchestrator README), `parked`, `done` and `archived` included. */
export const META_STATUSES = ['candidate', 'planning', 'ready', 'running', 'waiting', 'parked', 'done', 'archived'] as const;
export type MetaStatus = (typeof META_STATUSES)[number];

export const META_STATUS_TONE: Readonly<Record<MetaStatus, Tone>> = {
  candidate: 'purple',
  planning: 'blue',
  ready: 'blue',
  running: 'green',
  waiting: 'amber',
  parked: 'grey',
  done: 'done',
  archived: 'archived',
};

function toneOf(map: Readonly<Record<string, Tone>>, value: string | null | undefined): Tone {
  return (value && Object.hasOwn(map, value) ? map[value] : undefined) ?? 'neutral';
}

export function jiraTone(category: string | null | undefined): Tone {
  return toneOf(JIRA_CATEGORY_TONE, category);
}

export function metaTone(status: string | null | undefined): Tone {
  return toneOf(META_STATUS_TONE, status);
}

/** The class list for a chip: `chip tone-<tone>`. */
export function chipClass(tone: Tone): string {
  return `chip tone-${tone}`;
}
