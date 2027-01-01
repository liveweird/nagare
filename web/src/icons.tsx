import type { ReactNode } from "react";

function Icon({ children }: { children: ReactNode }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{children}</svg>;
}

export const BoardIcon = () => <Icon><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16M15 4v16" /></Icon>;
export const LanesIcon = () => <Icon><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9.5h18M3 14.5h18" /></Icon>;
export const AttentionIcon = () => <Icon><path d="M12 3 2.8 19h18.4L12 3Z" /><path d="M12 9v4m0 3h.01" /></Icon>;
export const QuestionIcon = () => <Icon><path d="M20 11a8 8 0 0 1-8 8 8 8 0 0 1-3-.6L5 20l1.2-3.7A8 8 0 1 1 20 11Z" /><path d="M10 9.3a2 2 0 0 1 4 .3c0 1.4-2 1.4-2 3m0 2.4h.01" /></Icon>;
export const ChevronIcon = () => <Icon><path d="m9 18 6-6-6-6" /></Icon>;
export const MenuIcon = () => <Icon><path d="M4 7h16M4 12h16M4 17h16" /></Icon>;
export const PlusIcon = () => <Icon><path d="M12 5v14M5 12h14" /></Icon>;
export const UserIcon = () => <Icon><circle cx="12" cy="8" r="3" /><path d="M5 20c.7-4 3-6 7-6s6.3 2 7 6" /></Icon>;
export const HistoryIcon = () => <Icon><path d="M4 12a8 8 0 1 0 2.3-5.7L4 8.6" /><path d="M4 4v4.6h4.6M12 8v5l3 2" /></Icon>;
export const LinksIcon = () => <Icon><rect x="3" y="3" width="7" height="6" rx="1.5" /><rect x="14" y="15" width="7" height="6" rx="1.5" /><path d="M6.5 9v6a3 3 0 0 0 3 3H14" /></Icon>;
export const ChecklistIcon = () => <Icon><path d="m3 7 2 2 4-5m-6 13 2 2 4-5M13 7h8m-8 10h8" /></Icon>;
export const CommentIcon = () => <Icon><path d="M20 14a3 3 0 0 1-3 3H9l-5 4V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3ZM8 8h8m-8 4h5" /></Icon>;
export const NotesIcon = () => <Icon><path d="M4 5h16M4 10h16M4 15h11M4 20h7" /></Icon>;
export const MoveIcon = () => <Icon><path d="M4 7h16l-4-4M20 17H4l4 4" /></Icon>;
export const SettingsIcon = () => <Icon><path d="M4 7h3m4 0h9M4 17h9m4 0h3" /><circle cx="9" cy="7" r="2" /><circle cx="15" cy="17" r="2" /></Icon>;
export const ArchiveIcon = () => <Icon><rect x="3" y="4" width="18" height="5" rx="1" /><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9m-9 4h4" /></Icon>;
export const ImportIcon = () => <Icon><path d="M12 3v12m-4-4 4 4 4-4M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" /></Icon>;
export const ExportIcon = () => <Icon><path d="M12 15V3m-4 4 4-4 4 4M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" /></Icon>;
export const EditIcon = () => <Icon><path d="m4 16-.8 4.8 4.8-.8L20 8l-4-4L4 16Zm10-10 4 4" /></Icon>;
export const SaveIcon = () => <Icon><path d="m5 12 4 4 10-10" /></Icon>;
export const CopyLinkIcon = () => <Icon><path d="m10 14 4-4m-5.8.8L5.5 13.5a3.5 3.5 0 0 0 5 5l2.7-2.7m-2.4-7.6 2.7-2.7a3.5 3.5 0 0 1 5 5l-2.7 2.7" /></Icon>;
export const ExpandIcon = () => <Icon><path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5" /></Icon>;
export const RestoreIcon = () => <Icon><path d="M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5" /></Icon>;
export const GripIcon = () => <Icon><path d="M9 5h.01m6 0h.01M9 12h.01m6 0h.01M9 19h.01m6 0h.01" strokeWidth="3" /></Icon>;
export const ArrowUpIcon = () => <Icon><path d="M12 19V5m-6 6 6-6 6 6" /></Icon>;
export const ArrowDownIcon = () => <Icon><path d="M12 5v14m-6-6 6 6 6-6" /></Icon>;
export const MergeIcon = () => <Icon><path d="M5 6h2a5 5 0 0 1 4 2l2 2a5 5 0 0 0 4 2h3M5 18h2a5 5 0 0 0 4-2l2-2a5 5 0 0 1 4-2m0-4 4 4-4 4" /></Icon>;
export const SplitIcon = () => <Icon><path d="M4 12h3a5 5 0 0 0 4-2l2-2a5 5 0 0 1 4-2h3M7 12a5 5 0 0 1 4 2l2 2a5 5 0 0 0 4 2h3M17 3l3 3-3 3m0 6 3 3-3 3" /></Icon>;
export const RefreshIcon = () => <Icon><path d="M20 5v5h-5M4 19v-5h5m-4-4a7 7 0 0 1 12-4l3 4m-16 4 3 4a7 7 0 0 0 12-4" /></Icon>;
export const CloseIcon = () => <Icon><path d="m6 6 12 12M18 6 6 18" /></Icon>;
export const SearchIcon = () => <Icon><circle cx="10.5" cy="10.5" r="5.5" /><path d="m15 15 5 5" /></Icon>;
export const FocusIcon = ({ filled = false }: { filled?: boolean }) => <Icon><path fill={filled ? "currentColor" : "none"} d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9L12 3Z" /></Icon>;
