import type { ReactNode } from "react";

function Icon({ children }: { children: ReactNode }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{children}</svg>;
}

export const BoardIcon = () => <Icon><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16M15 4v16" /></Icon>;
export const AttentionIcon = () => <Icon><path d="M12 3 2.8 19h18.4L12 3Z" /><path d="M12 9v4m0 3h.01" /></Icon>;
export const QuestionIcon = () => <Icon><path d="M20 11a8 8 0 0 1-8 8 8 8 0 0 1-3-.6L5 20l1.2-3.7A8 8 0 1 1 20 11Z" /><path d="M10 9.3a2 2 0 0 1 4 .3c0 1.4-2 1.4-2 3m0 2.4h.01" /></Icon>;
export const ChevronIcon = () => <Icon><path d="m9 18 6-6-6-6" /></Icon>;
export const MenuIcon = () => <Icon><path d="M4 7h16M4 12h16M4 17h16" /></Icon>;
export const PlusIcon = () => <Icon><path d="M12 5v14M5 12h14" /></Icon>;
export const UserIcon = () => <Icon><circle cx="12" cy="8" r="3" /><path d="M5 20c.7-4 3-6 7-6s6.3 2 7 6" /></Icon>;
export const HistoryIcon = () => <Icon><path d="M4 12a8 8 0 1 0 2.3-5.7L4 8.6" /><path d="M4 4v4.6h4.6M12 8v5l3 2" /></Icon>;
