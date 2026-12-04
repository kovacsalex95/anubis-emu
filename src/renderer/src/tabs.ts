import { useAnubis } from './store';

/**
 * The tab for a project key (by key, then by a tab titled with it), created when missing. META's own tab carries no
 * project key: META is not a project.
 */
export function tabForProjectKey(key: string): string {
  const st = useAnubis.getState();
  const tab = st.tabs.find((t) => t.projectKey === key) ?? st.tabs.find((t) => t.title === key);
  return tab ? tab.id : st.addTab(key, undefined, key === 'META' ? undefined : key);
}
