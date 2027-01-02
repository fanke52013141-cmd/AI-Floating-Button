export interface PageState {
  loggedIn: boolean;
  composer: boolean;
  generating: boolean;
  deepThink: boolean | null;
  smartSearch: boolean | null;
  deepThinkFound: boolean;
  smartSearchFound: boolean;
  adapterVersion: string;
  pageId: string;
  updatedAt: number;
}

export const EMPTY_PAGE: PageState = {
  loggedIn: false,
  composer: false,
  generating: false,
  deepThink: null,
  smartSearch: null,
  deepThinkFound: false,
  smartSearchFound: false,
  adapterVersion: "",
  pageId: "",
  updatedAt: 0,
};

export interface PanelInfo {
  orbOwner: boolean;
  id: string;
  title: string;
  expanded: boolean;
  connected: boolean;
  lastUsed: number;
}

export interface InitialState {
  orbEdge?: number;
  id: string;
  expanded: boolean;
  page: PageState;
  directory: PanelInfo[];
}

export type StreamEvent =
  | { type: "accepted"; requestId: string }
  | { type: "phase"; requestId: string; phase: string }
  | { type: "delta"; requestId: string; text: string }
  | { type: "replace"; requestId: string; text: string }
  | { type: "thinking"; requestId: string; text: string }
  | { type: "thinkingReplace"; requestId: string; text: string }
  | { type: "attachment"; requestId: string; state: string; detail: string }
  | { type: "sent"; href?:string; requestId: string }
  | { type: "stopRequested"; requestId: string; clicked: boolean }
  | { type: "done"; href?:string; requestId: string; text: string; html: string; stopped: boolean }
  | { type: "error"; requestId: string; code: string; message: string };

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  html?: string;
  error?: string;
  stopped?: boolean;
  thinking?: string;
  attachmentName?: string;
}

export interface ActiveTurn {
  requestId: string;
  localId: string;
  phase: string;
  answer: string;
  html: string;
  thinking: string;
  attachmentState?: string;
  attachmentDetail?: string;
  stopRequested?: boolean;
}

export interface ChatState {
  messages: ChatMessage[];
  active: ActiveTurn | null;
}

export interface Attachment {
  path: string;
  name: string;
}

export interface ConversationItem {
  id: string;
  title: string;
  href: string;
  active?: boolean;
}

export interface HistoryMessage {
  role: "user" | "assistant";
  text: string;
  html?: string;
}
