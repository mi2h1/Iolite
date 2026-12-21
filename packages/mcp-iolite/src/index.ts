/**
 * MCP サーバー `iolite` が提供する予定の道具（引継書 5.9）。
 * 実装はステップ4（write_handover）以降で順に追加する。
 */
export const PLANNED_TOOLS = [
  'write_handover',
  'read_thread_log',
  'show_visual',
  'list_projects',
  'search_threads',
  'read_project_summary',
  'read_project_file',
  'list_assets',
  'delegate',
] as const;

export type ToolName = (typeof PLANNED_TOOLS)[number];
