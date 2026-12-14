import { COBALT_WORKSPACE_NAVIGATION, workspacePath } from './cobaltWorkspaceNavigation.js';

const DISPLAY_QUERY = Object.freeze({
  'displays/announcements': '?manage=1',
  'displays/promotions': '?preview=1',
  'displays/leaderboard': '?preview=1',
  'displays/combined': '?preview=1',
  'displays/dealers': '?preview=1',
});

/** The 41 tools share their ordered route labels with the lightweight navigation. */
export const COBALT_WORKSPACES = Object.freeze(Object.fromEntries(
  Object.entries(COBALT_WORKSPACE_NAVIGATION).map(([section, { title, routes }]) => [section, Object.freeze({
    title,
    tools: Object.freeze(Object.entries(routes).map(([route, label]) => Object.freeze({
      label,
      href: `/commander/${route}${DISPLAY_QUERY[route] || ''}`,
      art: route.replaceAll('/', '-'),
    }))),
  })]),
));

export const REPORT_TOOLS = COBALT_WORKSPACES.reports.tools;
export function getWorkspaceTools(section) {
  return COBALT_WORKSPACES[section]?.tools || [];
}

export function matchWorkspaceTool(tool, path) {
  return Boolean(tool?.href && typeof path === 'string' && workspacePath(path) === workspacePath(tool.href));
}

export function getWorkspaceTool(path) {
  for (const [section, workspace] of Object.entries(COBALT_WORKSPACES)) {
    const tool = workspace.tools.find((item) => matchWorkspaceTool(item, path));
    if (tool) return { ...tool, section };
  }
  return null;
}
