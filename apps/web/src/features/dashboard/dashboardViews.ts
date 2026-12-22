export const DASHBOARD_VIEWS = ['usage', 'runway'] as const;
export type DashboardView = (typeof DASHBOARD_VIEWS)[number];
