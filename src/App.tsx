import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import DOMPurify from "dompurify";
import { marked } from "marked";
import {
  EMPTY_PAGE,
  type ActiveTurn,
  type Attachment,
  type ChatMessage,
  type ChatState,
  type ConversationItem,
  type HistoryMessage,
  type InitialState,
  type PanelInfo,
  type PageState,
  type StreamEvent,
} from "./types";

const DEFAULT_DOC_PROMPT = "请阅读并总结这份文档的主要内容。";

const PHASE_LABEL: Record<string, string> = {
  preparing: "准备发送…",
  preparing_upload: "准备上传文档…",
  syncing_modes: "同步模式开关…",
  sending: "正在发送…",
  waiting: "等待 DeepSeek 回复…",
  thinking: "深度思考中…",
  answering: "正在生成回复…",
  streaming: "正在生成回复…",
};

let uidCounter = 0;
function uid(prefix = "m"): string {
  uidCounter += 1;
  return `${prefix}-${Date.now()}-${uidCounter}`;
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function sanitize(html: string): string {
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: [
      "button",
      "svg",
      "style",
      "script",
      "iframe",
      "form",
      "input",
      "textarea",
      "select",
      "option",
      "link",
      "meta",
      "noscript",
    ],
    FORBID_ATTR: ["style", "onerror", "onclick", "onload"],
  }) as string;
}

function renderMarkdownLite(text: string): string {
  try {
    const html = marked.parse(text, { async: false, gfm: true, breaks: true }) as string;
    return sanitize(html);
  } catch {
    return "";
  }
}

function activeLabel(a: ActiveTurn): string {
  if (a.attachmentState === "uploading") {
    return `正在上传 ${a.attachmentDetail || "文档"}…`;
  }
  if (a.attachmentState === "ready" && a.phase === "preparing_upload") {
    return "附件已就绪，正在发送…";
  }
  return PHASE_LABEL[a.phase] || "处理中…";
}

export default function App() {
  const [expanded, setExpanded] = useState(false);
  const [panelId, setPanelId] = useState("main");
  const [directory, setDirectory] = useState<PanelInfo[]>([]);
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [page, setPage] = useState<PageState>(EMPTY_PAGE);
  const [chat, setChat] = useState<ChatState>({ messages: [], active: null });
  const [draft, setDraft] = useState("");
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [modeBusy, setModeBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; level: string; id: number } | null>(null);
  const [probeData, setProbeData] = useState<unknown>(null);
  const [probeOpen, setProbeOpen] = useState(false);
  const [unread, setUnread] = useState(false);
  const [nearBottom, setNearBottom] = useState(true);
  const [convOpen, setConvOpen] = useState(false);
  const [convs, setConvs] = useState<ConversationItem[]>([]);
  const [convLoading, setConvLoading] = useState(false);
  const [convError, setConvError] = useState("");
  const [convSwitching, setConvSwitching] = useState(false);
  const [convSwitchingHref, setConvSwitchingHref] = useState("");

  const expandedRef = useRef(expanded);
  const closingRef = useRef(false);
  const convOpenRef = useRef(convOpen);
  const convSwitchingRef = useRef(convSwitching);
  const convTimeoutRef = useRef<number | null>(null);
  const switchTimeoutRef = useRef<number | null>(null);
  const toastTimer = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const pickingFileRef = useRef(false);
  const blurGuardUntilRef = useRef(0);
  const dragRef = useRef({ x: 0, y: 0, active: false, moved: false });
  const directoryOpenRef = useRef(false);
  const directoryHideTimerRef = useRef<number | null>(null);
  const orbLayerRef = useRef<HTMLDivElement | null>(null);
  const directoryPointerRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    expandedRef.current = expanded;
  }, [expanded]);

  useEffect(() => {
    convOpenRef.current = convOpen;
  }, [convOpen]);

  useEffect(() => {
    convSwitchingRef.current = convSwitching;
  }, [convSwitching]);

  const showToast = useCallback((message: string, level = "info") => {
    setToast({ message, level, id: Date.now() });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3000);
  }, []);

  // ------------------------------------------------------------ bootstrap + events
  useEffect(() => {
    let disposed = false;

    const panelWindow = getCurrentWindow();
    const unlisteners: Promise<UnlistenFn>[] = [];
    unlisteners.push(
      panelWindow.listen<PanelInfo[]>("dsf-directory", (e) => {
        setDirectory(Array.isArray(e.payload) ? e.payload : []);
      })
    );
    unlisteners.push(
      panelWindow.listen<boolean>("dsf-orb-directory", (e) => {
        directoryOpenRef.current = !!e.payload;
        setDirectoryOpen(!!e.payload);
      })
    );
    unlisteners.push(
      panelWindow.listen<PageState>("dsf-page-state", (e) => {
        setPage(e.payload);
      })
    );
    unlisteners.push(
      panelWindow.listen<{ level: string; message: string }>("dsf-toast", (e) => {
        showToast(e.payload.message, e.payload.level);
      })
    );
    unlisteners.push(
      panelWindow.listen<{ token: string; data: unknown }>("dsf-probe", (e) => {
        setProbeData(e.payload.data);
        setProbeOpen(true);
      })
    );
    unlisteners.push(
      panelWindow.listen<{ ok: boolean; message: string }>("dsf-new-chat-result", (e) => {
        if (e.payload.ok) {
          setChat({ messages: [], active: null });
          setNearBottom(true);
          invoke("update_panel_title", { title: "新对话" }).catch(() => {});
          showToast("已开启新对话", "info");
        } else {
          showToast(e.payload.message || "无法开启新对话", "error");
        }
      })
    );
    unlisteners.push(
      panelWindow.listen<{ token: string; items: ConversationItem[] }>("dsf-conversations", (e) => {
        if (convTimeoutRef.current) {
          window.clearTimeout(convTimeoutRef.current);
          convTimeoutRef.current = null;
        }
        const items = Array.isArray(e.payload.items) ? e.payload.items : [];
        setConvs(items);
        setConvLoading(false);
        setConvError("");
      })
    );
    unlisteners.push(
      panelWindow.listen<{ ok: boolean; message?: string; href?: string; messages?: HistoryMessage[] }>(
        "dsf-conversation-opened",
        (e) => {
          if (switchTimeoutRef.current) {
            window.clearTimeout(switchTimeoutRef.current);
            switchTimeoutRef.current = null;
          }
          setConvSwitching(false);
          setConvSwitchingHref("");
          const p = e.payload;
          if (!p.ok) {
            blurGuardUntilRef.current = Date.now() + 1200;
            getCurrentWindow().setFocus().catch(() => {});
            showToast(p.message || "切换对话失败", "error");
            return;
          }
          const list = Array.isArray(p.messages) ? p.messages : [];
          const mapped: ChatMessage[] = list.map((m) => ({
            id: uid("h"),
            role: m.role === "user" ? "user" : "assistant",
            text: m.text || "",
            html: m.role === "assistant" && m.html ? m.html : undefined,
          }));
          setChat({ messages: mapped, active: null });
          setConvs((prev) => prev.map((c) => ({ ...c, active: c.href === p.href })));
          setConvOpen(false);
          setNearBottom(true);
          blurGuardUntilRef.current = Date.now() + 1200;
          getCurrentWindow().setFocus().catch(() => {});
          showToast(mapped.length ? "已载入历史对话" : "已切换对话", "info");
        }
      )
    );
    unlisteners.push(
      panelWindow.listen<boolean>("dsf-expanded", (e) => {
        const next = !!e.payload;
        closingRef.current = false;
        setClosing(false);
        setExpanded(next);
        if (next) {
          blurGuardUntilRef.current = Date.now() + 650;
          setUnread(false);
        } else {
          cancelOrbDirectoryHide();
          directoryOpenRef.current = false;
          setDirectoryOpen(false);
          setConvOpen(false);
          setConvSwitching(false);
          setConvSwitchingHref("");
        }
      })
    );
    unlisteners.push(
      panelWindow.listen("dsf-collapse-start", () => {
        closingRef.current = true;
        setClosing(true);
      })
    );

    // Read the native state only after every listener is ready. Dynamic windows
    // can be expanded before React mounts; this prevents a missed early event
    // from leaving an orb inside a panel-sized window.
    Promise.all(unlisteners)
      .then(() => invoke<InitialState>("get_initial_state"))
      .then((st) => {
        if (disposed) return;
        setPanelId(st.id);
        setExpanded(st.expanded);
        setPage(st.page);
        setDirectory(st.directory || []);
      })
      .catch(() => {});

    return () => {
      disposed = true;
      cancelOrbDirectoryHide();
      if (convTimeoutRef.current) {
        window.clearTimeout(convTimeoutRef.current);
        convTimeoutRef.current = null;
      }
      if (switchTimeoutRef.current) {
        window.clearTimeout(switchTimeoutRef.current);
        switchTimeoutRef.current = null;
      }
      unlisteners.forEach((p) => p.then((fn) => fn()).catch(() => {}));
    };
  }, [showToast]);

  // focus + textarea auto-grow
  useEffect(() => {
    if (expanded) {
      const t = window.setTimeout(() => taRef.current?.focus(), 120);
      return () => window.clearTimeout(t);
    }
  }, [expanded]);

  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 120)}px`;
  }, [draft, expanded]);

  // escape closes the conversation drawer first, otherwise collapses the panel
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !expandedRef.current) return;
      if (convOpenRef.current) {
        if (!convSwitchingRef.current) setConvOpen(false);
        return;
      }
      collapseAnimated();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [convOpen]);

  // 多窗口同时展开时不能因焦点切换而自动收起；Esc 仍可收起当前窗口。
  const scrollToBottom = (smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };

  useEffect(() => {
    if (!expanded || !nearBottom) return;
    const id = requestAnimationFrame(() => scrollToBottom(false));
    return () => cancelAnimationFrame(id);
  }, [chat, expanded, nearBottom]);

  // ------------------------------------------------------------ titlebar drag
  function onTitlebarPointerDown(e: React.PointerEvent<HTMLElement>) {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target && target.closest("button")) return;
    // 拖动会触发窗口失焦事件；屏蔽失焦自动收起，否则刚按下就被缩回悬浮球。
    blurGuardUntilRef.current = Date.now() + 2000;
    try {
      e.preventDefault();
    } catch {
      /* ignore */
    }
    getCurrentWindow().startDragging().catch(() => {});
  }

  // ------------------------------------------------------------ window actions
  async function handleExpand() {
    cancelOrbDirectoryHide();
    directoryOpenRef.current = false;
    try {
      const v = await invoke<boolean>("expand_window");
      setExpanded(v);
      if (v) {
        blurGuardUntilRef.current = Date.now() + 650;
        setUnread(false);
      }
    } catch (e) {
      showToast(String(e), "error");
    }
  }

  function collapseAnimated() {
    if (!expandedRef.current || closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    window.setTimeout(() => {
      void invoke<boolean>("collapse_window")
        .then((v) => {
          if (typeof v === "boolean") setExpanded(v);
        })
        .catch(() => {})
        .finally(() => {
          closingRef.current = false;
          setClosing(false);
        });
    }, 140);
  }

  function handleCollapse() {
    collapseAnimated();
  }

  async function handleCreatePanel() {
    try {
      await invoke<string>("create_panel");
    } catch (e) {
      showToast(String(e), "error");
    }
  }

  async function handleExpandAll() {
    try {
      await invoke("expand_all_panels");
    } catch (e) {
      showToast(String(e), "error");
    }
  }

  async function handleCollapseAll() {
    try {
      await invoke("collapse_all_panels");
    } catch (e) {
      showToast(String(e), "error");
    }
  }

  async function handleOpenPanel(id: string) {
    try {
      if (panelId === "main") {
        cancelOrbDirectoryHide();
        directoryOpenRef.current = false;
        await invoke("hide_orb_directory");
      }
      await invoke("open_panel", { id });
    } catch (e) {
      showToast(String(e), "error");
    }
  }

  function cancelOrbDirectoryHide() {
    if (directoryHideTimerRef.current !== null) {
      window.clearTimeout(directoryHideTimerRef.current);
      directoryHideTimerRef.current = null;
    }
  }

  function trackDirectoryPointer(e: React.PointerEvent<HTMLDivElement>) {
    directoryPointerRef.current = { x: e.screenX, y: e.screenY };
    cancelOrbDirectoryHide();
  }

  function showOrbDirectory(e: React.PointerEvent<HTMLDivElement>) {
    trackDirectoryPointer(e);
    if (directory.length > 1 && !directoryOpenRef.current) {
      directoryOpenRef.current = true;
      invoke("show_orb_directory").catch((error) => {
        directoryOpenRef.current = false;
        setDirectoryOpen(false);
        showToast(String(error), "error");
      });
    }
  }

  function hideOrbDirectory(e: React.PointerEvent<HTMLDivElement>) {
    directoryPointerRef.current = { x: e.screenX, y: e.screenY };
    cancelOrbDirectoryHide();
    if (!directoryOpenRef.current) return;
    const { x, y } = directoryPointerRef.current;
    directoryHideTimerRef.current = window.setTimeout(() => {
      directoryHideTimerRef.current = null;
      const element = document.elementFromPoint(x - window.screenX, y - window.screenY);
      if (element && orbLayerRef.current?.contains(element)) {
        return;
      }
      directoryOpenRef.current = false;
      invoke("hide_orb_directory").catch(() => {});
    }, 240);
  }

  async function openDeepSeek() {
    try {
      await invoke("show_deepseek");
    } catch (e) {
      showToast(String(e), "error");
    }
  }

  async function goLogin() {
    await openDeepSeek();
    await handleCollapse();
    showToast("请在 DeepSeek 页面完成登录，登录后点击悬浮图标", "info");
  }

  async function quitApp() {
    try {
      await invoke("quit_app");
    } catch {
      /* ignore */
    }
  }

  // ------------------------------------------------------------ orb drag / click
  function onOrbPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    dragRef.current = { x: e.clientX, y: e.clientY, active: true, moved: false };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  }

  function onOrbPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    if (!d.active) return;
    if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 5) {
      d.active = false;
      d.moved = true;
      blurGuardUntilRef.current = Date.now() + 2000;
      getCurrentWindow().startDragging().catch(() => {});
    }
  }

  function onOrbPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    if (!d.active) return;
    d.active = false;
    if (!d.moved && e.button === 0) {
      void handleExpand();
    }
  }

  // ------------------------------------------------------------ modes
  async function toggleMode(mode: "deepThink" | "smartSearch") {
    if (!page.loggedIn || !page.composer) {
      showToast("请先登录 DeepSeek 再切换模式", "error");
      return;
    }
    if (modeBusy) return;
    const cur = mode === "deepThink" ? page.deepThink : page.smartSearch;
    const want = !cur;
    setModeBusy(mode);
    try {
      await invoke("set_mode", { mode, value: want });
    } catch (e) {
      showToast(String(e), "error");
      setModeBusy(null);
      return;
    }
    window.setTimeout(() => {
      setModeBusy((m) => (m === mode ? null : m));
    }, 1500);
  }

  // ------------------------------------------------------------ stream events
  const handleStreamEvent = useCallback((evt: StreamEvent, localId: string) => {
    if ((evt.type === "done" || evt.type === "error") && !expandedRef.current) {
      setUnread(true);
    }
    setChat((prev) => {
      const a = prev.active;
      if (!a || a.localId !== localId) return prev;
      if (a.requestId && evt.requestId && a.requestId !== evt.requestId) return prev;

      switch (evt.type) {
        case "accepted":
          return { ...prev, active: { ...a, requestId: evt.requestId } };
        case "phase":
          return { ...prev, active: { ...a, phase: evt.phase } };
        case "delta":
          return { ...prev, active: { ...a, answer: a.answer + evt.text } };
        case "replace":
          return { ...prev, active: { ...a, answer: evt.text } };
        case "thinking":
          return { ...prev, active: { ...a, thinking: a.thinking + evt.text } };
        case "thinkingReplace":
          return { ...prev, active: { ...a, thinking: evt.text } };
        case "attachment":
          return {
            ...prev,
            active: { ...a, attachmentState: evt.state, attachmentDetail: evt.detail },
          };
        case "sent":
          return { ...prev, active: { ...a, phase: "streaming" } };
        case "stopRequested":
          return { ...prev, active: { ...a, stopRequested: true } };
        case "done": {
          const answer = evt.text || a.answer;
          const msg: ChatMessage = {
            id: uid(),
            role: "assistant",
            text: answer,
            html: evt.html || a.html,
            stopped: evt.stopped,
            thinking: a.thinking || undefined,
          };
          return { messages: [...prev.messages, msg], active: null };
        }
        case "error": {
          const msg: ChatMessage = {
            id: uid(),
            role: "assistant",
            text: "",
            error: evt.message || "DeepSeek 网页操作失败",
          };
          return { messages: [...prev.messages, msg], active: null };
        }
        default:
          return prev;
      }
    });
  }, []);

  // ------------------------------------------------------------ composer actions
  async function handlePickFile() {
    if (chat.active) {
      showToast("请等待当前回复完成后再更换附件", "info");
      return;
    }
    pickingFileRef.current = true;
    blurGuardUntilRef.current = Date.now() + 60000;
    try {
      const p = await invoke<string | null>("pick_file");
      if (p) setAttachment({ path: p, name: baseName(p) });
    } catch (e) {
      showToast(String(e), "error");
    } finally {
      pickingFileRef.current = false;
      blurGuardUntilRef.current = Date.now() + 1500;
      try {
        await getCurrentWindow().setFocus();
      } catch {
        /* ignore */
      }
    }
  }

  async function handleSend() {
    if (chat.active) return;
    if (!page.loggedIn) {
      showToast("请先登录 DeepSeek", "error");
      return;
    }
    if (!page.composer) {
      showToast("没有找到 DeepSeek 输入框，请点右上角打开网页查看", "error");
      return;
    }
    let text = draft.trim();
    const att = attachment;
    if (!text && !att) return;
    if (!text && att) text = DEFAULT_DOC_PROMPT;
    if (chat.messages.length === 0) {
      const title = att && text === DEFAULT_DOC_PROMPT ? att.name : text;
      invoke("update_panel_title", { title }).catch(() => {});
    }

    const localId = uid("turn");
    const userMsg: ChatMessage = {
      id: uid(),
      role: "user",
      text,
      attachmentName: att?.name,
    };
    setChat((prev) => ({
      messages: [...prev.messages, userMsg],
      active: {
        requestId: "",
        localId,
        phase: att ? "preparing_upload" : "preparing",
        answer: "",
        html: "",
        thinking: "",
      },
    }));
    setDraft("");
    setAttachment(null);
    setNearBottom(true);

    const channel = new Channel<StreamEvent>();
    channel.onmessage = (evt) => handleStreamEvent(evt, localId);

    try {
      const rid = await invoke<string>("chat_send", {
        payload: {
          text,
          attachmentPath: att?.path ?? null,
          deepThink: !!page.deepThink,
          smartSearch: !!page.smartSearch,
        },
        onEvent: channel,
      });
      setChat((prev) =>
        prev.active && prev.active.localId === localId
          ? { ...prev, active: { ...prev.active, requestId: rid } }
          : prev
      );
    } catch (e) {
      setChat((prev) => {
        const msgs = prev.messages.filter((m) => m.id !== userMsg.id);
        return {
          messages: msgs,
          active: prev.active?.localId === localId ? null : prev.active,
        };
      });
      setDraft(text === DEFAULT_DOC_PROMPT && att ? "" : text);
      if (att) setAttachment(att);
      showToast(String(e), "error");
    }
  }

  async function handleStop() {
    try {
      await invoke("stop_generation");
    } catch (e) {
      showToast(String(e), "error");
    }
  }

  async function handleNewChat() {
    if (chat.active) {
      showToast("请先等待当前回复结束或停止生成", "info");
      return;
    }
    if (!page.loggedIn) {
      showToast("请先登录 DeepSeek", "error");
      return;
    }
    try {
      await invoke("new_chat");
    } catch (e) {
      showToast(String(e), "error");
    }
  }

  // ------------------------------------------------------------ conversations
  function requestConversations() {
    setConvError("");
    setConvLoading(true);
    if (convTimeoutRef.current) window.clearTimeout(convTimeoutRef.current);
    convTimeoutRef.current = window.setTimeout(() => {
      setConvLoading(false);
      setConvError("读取对话历史超时，请确认 DeepSeek 网页已连接后重试");
    }, 4500);
    invoke("list_conversations").catch((e) => {
      if (convTimeoutRef.current) {
        window.clearTimeout(convTimeoutRef.current);
        convTimeoutRef.current = null;
      }
      setConvLoading(false);
      setConvError(String(e));
    });
  }

  function handleOpenConversations() {
    if (!page.loggedIn) {
      showToast("请先登录 DeepSeek 再查看对话历史", "error");
      return;
    }
    setConvOpen(true);
    requestConversations();
  }

  async function chooseConversation(item: ConversationItem) {
    if (convSwitching) return;
    if (chat.active) {
      showToast("请先等待当前回复结束或停止生成", "info");
      return;
    }
    setConvSwitching(true);
    setConvSwitchingHref(item.href);
    invoke("update_panel_title", { title: item.title }).catch(() => {});
    // 切换会话时隐藏网页可能会抢焦点，先屏蔽失焦自动收起，完成后再把焦点还给面板。
    blurGuardUntilRef.current = Date.now() + 13000;
    if (switchTimeoutRef.current) window.clearTimeout(switchTimeoutRef.current);
    switchTimeoutRef.current = window.setTimeout(() => {
      setConvSwitching(false);
      setConvSwitchingHref("");
      blurGuardUntilRef.current = Date.now() + 1200;
      getCurrentWindow().setFocus().catch(() => {});
      showToast("切换对话超时，请重试", "error");
    }, 11000);
    try {
      await invoke("open_conversation", { href: item.href });
    } catch (e) {
      if (switchTimeoutRef.current) {
        window.clearTimeout(switchTimeoutRef.current);
        switchTimeoutRef.current = null;
      }
      setConvSwitching(false);
      setConvSwitchingHref("");
      blurGuardUntilRef.current = Date.now() + 1200;
      getCurrentWindow().setFocus().catch(() => {});
      showToast(String(e), "error");
    }
  }

  async function runProbe() {
    try {
      setProbeData(null);
      await invoke<string>("probe_page");
      showToast("正在采集网页结构…", "info");
    } catch (e) {
      showToast(String(e), "error");
    }
  }

  async function copyProbe() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(probeData, null, 2));
      showToast("诊断信息已复制", "info");
    } catch {
      showToast("复制失败，请查看 probe.json", "error");
    }
  }

  function onMessagesScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    setNearBottom(dist < 80);
  }

  function onAnswerClick(e: React.MouseEvent) {
    const target = e.target as HTMLElement;
    const a = target.closest("a");
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute("href") || "";
    if (/^https?:\/\//i.test(href)) {
      invoke("open_external", { url: href }).catch(() => {});
    }
  }

  function onDraftKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSend();
    }
  }

  // ------------------------------------------------------------ render helpers
  const connecting = page.adapterVersion === "";
  const connText = connecting
    ? "连接中"
    : !page.loggedIn
    ? "未登录"
    : page.generating
    ? "生成中"
    : "已连接";
  const connClass = connecting ? "conn connecting" : !page.loggedIn ? "conn offline" : "conn online";
  const mascotStatus = connecting ? "connecting" : page.loggedIn ? "online" : "offline";

  const canSend = !chat.active && (draft.trim().length > 0 || !!attachment);
  const modeDisabled = !page.loggedIn || !page.composer || !!chat.active;

  if (!expanded) {
    return (
      <div
      ref={orbLayerRef}
      className={`orb-layer${directoryOpen ? " has-directory" : ""}`}
      onPointerEnter={trackDirectoryPointer}
      onPointerMove={trackDirectoryPointer}
      onPointerLeave={hideOrbDirectory}
    >
        {directoryOpen && (
          <section className="orb-directory" aria-label="悬浮对话目录">
            <div className="orb-directory-head">
              <span>悬浮对话</span>
            </div>
            <div className="orb-directory-list">
              {directory.map((item, index) => (
                <button key={item.id} className="orb-directory-item" onClick={() => void handleOpenPanel(item.id)}>
                  <span className="directory-index">{index + 1}</span>
                  <span className={`directory-status${item.connected ? " online" : ""}`} />
                  <span className="directory-title">{item.title}</span>
                </button>
              ))}
            </div>
          </section>
        )}
        <div
          className="orb"
          onPointerEnter={showOrbDirectory}
          onPointerDown={onOrbPointerDown}
          onPointerMove={onOrbPointerMove}
          onPointerUp={onOrbPointerUp}
          onContextMenu={(e) => {
            e.preventDefault();
            void handleExpand();
          }}
        >
          <WhaleLogo size={96} status={mascotStatus} />
          {unread && <span className="orb-unread" />}
        </div>
      </div>
    );
  }

  return (
    <div className={`app${closing ? " closing" : ""}`}>
      <div className="panel">
        <header className="titlebar" onPointerDown={onTitlebarPointerDown}>
          <div className="brand">
            <span className={`brand-logo ${connClass}`} data-tip={connText} aria-label={`连接状态：${connText}`}>
              <WhaleLogo size={40} status={mascotStatus} />
            </span>
            <div className="brand-actions">
              <button className="tbtn" data-tip="新开悬浮窗" aria-label="新开悬浮窗" onClick={() => void handleCreatePanel()}>
                <NewWindowIcon />
              </button>
              <button className="tbtn" data-tip="全部悬浮窗均匀展开" aria-label="全部悬浮窗均匀展开" onClick={() => void handleExpandAll()}>
                <ExpandAllIcon />
              </button>
              <button className="tbtn" data-tip="全部悬浮窗均匀折叠" aria-label="全部悬浮窗均匀折叠" onClick={() => void handleCollapseAll()}>
                <CollapseAllIcon />
              </button>
            </div>
          </div>
          <div className="title-actions">
            <button className="tbtn" data-tip="对话历史" aria-label="对话历史" onClick={handleOpenConversations}>
              <ListIcon />
            </button>
            <button className="tbtn" data-tip="最小化为悬浮球" aria-label="最小化为悬浮球" onClick={collapseAnimated}>
              <MinusIcon />
            </button>
            <button className="tbtn power" data-tip="退出悬浮助手" aria-label="退出悬浮助手" onClick={() => void quitApp()}>
              <PowerIcon />
            </button>
          </div>
        </header>

        <div className="messages-wrap">
          <div className="messages" ref={scrollRef} onScroll={onMessagesScroll}>
            {connecting && (
              <div className="login-banner soft">
                <div className="login-text">
                  <b>正在连接 DeepSeek 网页…</b>
                  <span>首次启动会自动打开登录页，登录后回到这里即可。</span>
                </div>
              </div>
            )}

            {!connecting && !page.loggedIn && (
              <div className="login-banner">
                <div className="login-text">
                  <b>登录 DeepSeek 后开始对话</b>
                  <span>登录状态会自动保留；本工具不保存你的账号和密码。</span>
                </div>
                <button className="login-btn" onClick={() => void goLogin()}>
                  去登录
                </button>
              </div>
            )}

            {!connecting && page.loggedIn && !page.composer && (
              <div className="login-banner warn">
                <div className="login-text">
                  <b>正在重新适配 DeepSeek 页面</b>
                  <span>暂时没有识别到输入框，请稍候重试。</span>
                </div>
              </div>
            )}

            {chat.messages.length === 0 && !chat.active && (
              <div className="welcome">
                <div className="welcome-logo">
                  <WhaleLogo size={72} />
                </div>
                <div className="welcome-title">你好，我能帮什么忙吗？</div>
              </div>
            )}

            {chat.messages.map((m) => (
              <MessageItem key={m.id} message={m} onAnswerClick={onAnswerClick} />
            ))}

            {chat.active && <ActiveMessage turn={chat.active} />}

            <div className="messages-end" />
          </div>

          {!nearBottom && (chat.messages.length > 0 || chat.active) && (
            <button
              className="to-bottom"
              data-tip="回到底部"
              aria-label="回到底部"
              onClick={() => {
                setNearBottom(true);
                scrollToBottom(true);
              }}
            >
              <ChevronDownIcon />
            </button>
          )}
        </div>

        <footer className="composer-area">
          {attachment && (
            <div className="attach-row">
              <span className="attach-chip">
                <FileIcon />
                <span className="attach-name">{attachment.name}</span>
                <button
                  className="attach-x"
                  title="移除附件"
                  onClick={() => setAttachment(null)}
                  disabled={!!chat.active}
                >
                  <XIcon />
                </button>
              </span>
            </div>
          )}

          <div className="composer-wrap">
            <div className="composer-peek" aria-hidden="true">
              <span className="peek-bubble b1" />
              <span className="peek-bubble b2" />
              <span className="peek-bubble b3" />
              <span className="peek-whale">
                <WhaleLogo size={86} />
              </span>
            </div>

            <div className="composer">
            <textarea
              ref={taRef}
              className="composer-input"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onDraftKeyDown}
              rows={1}
              placeholder="给 DeepSeek 发送消息"
              spellCheck={false}
              disabled={!!chat.active}
            />

            <div className="composer-bar">
              <div className="modes">
                <button
                  className={`mode-pill icon-only${page.deepThink ? " on" : ""}${modeBusy === "deepThink" ? " pending" : ""}`}
                  disabled={modeDisabled || !!modeBusy || (page.loggedIn && !page.deepThinkFound)}
                  onClick={() => void toggleMode("deepThink")}
                  aria-label="深度思考"
                  aria-pressed={!!page.deepThink}
                  data-tip={page.deepThink ? "深度思考 · 已开启" : "深度思考 · 已关闭"}
                >
                  <DeepThinkIcon />
                </button>
                <button
                  className={`mode-pill icon-only${page.smartSearch ? " on" : ""}${modeBusy === "smartSearch" ? " pending" : ""}`}
                  disabled={modeDisabled || !!modeBusy || (page.loggedIn && !page.smartSearchFound)}
                  onClick={() => void toggleMode("smartSearch")}
                  aria-label="联网搜索"
                  aria-pressed={!!page.smartSearch}
                  data-tip={page.smartSearch ? "联网搜索 · 已开启" : "联网搜索 · 已关闭"}
                >
                  <GlobeIcon />
                </button>
              </div>

              <div className="composer-right">
                <button
                  className="icon-btn"
                  data-tip="添加文档（PDF / Word / PPT / 图片等）"
                  aria-label="添加文档"
                  onClick={() => void handlePickFile()}
                  disabled={!!chat.active}
                >
                  <PaperclipIcon />
                </button>
                {chat.active ? (
                  <button className="send-btn stop" data-tip="停止生成" aria-label="停止生成" onClick={() => void handleStop()}>
                    <StopIcon />
                  </button>
                ) : (
                  <button
                    className="send-btn"
                    data-tip="发送（Enter）"
                    aria-label="发送"
                    disabled={!canSend}
                    onClick={() => void handleSend()}
                  >
                    <UpIcon />
                  </button>
                )}
              </div>
            </div>
            </div>
          </div>
        </footer>

        {convOpen && (
          <div
            className="conv-overlay"
            onPointerDown={(e) => {
              if (e.target === e.currentTarget && !convSwitching) setConvOpen(false);
            }}
          >
            <aside className="conv-drawer">
              <div className="conv-head">
                <div className="conv-head-title">
                  <ListIcon />
                  <span>对话历史</span>
                </div>
                <div className="conv-head-actions">
                  <button
                    className={`conv-icon-btn${convLoading ? " spinning" : ""}`}
                    title="刷新列表"
                    onClick={() => requestConversations()}
                    disabled={convLoading || convSwitching}
                  >
                    <RefreshIcon />
                  </button>
                  <button
                    className="conv-icon-btn"
                    title="关闭"
                    onClick={() => setConvOpen(false)}
                    disabled={convSwitching}
                  >
                    <XIcon />
                  </button>
                </div>
              </div>

              <div className="conv-body">
                {convLoading && convs.length === 0 && (
                  <div className="conv-state">
                    <span className="spinner" />
                    <span>正在读取 DeepSeek 对话历史…</span>
                  </div>
                )}
                {convError && (
                  <div className="conv-state error">
                    <span>{convError}</span>
                    <button className="conv-retry" onClick={() => requestConversations()}>
                      重试
                    </button>
                  </div>
                )}
                {!convLoading && !convError && convs.length === 0 && (
                  <div className="conv-state">还没有可显示的对话</div>
                )}
                {convs.map((c, i) => {
                  const isSwitching = convSwitching && convSwitchingHref === c.href;
                  return (
                    <button
                      key={c.href}
                      className={`conv-item${c.active ? " active" : ""}${isSwitching ? " switching" : ""}`}
                      title={c.title}
                      disabled={convSwitching}
                      onClick={() => void chooseConversation(c)}
                    >
                      <span className="conv-item-index">{i + 1}</span>
                      <span className="conv-item-title">{c.title}</span>
                      {isSwitching ? (
                        <span className="spinner" />
                      ) : c.active ? (
                        <span className="conv-badge">当前</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </aside>
          </div>
        )}

        {toast && (
          <div className={`toast ${toast.level}`} key={toast.id}>
            {toast.message}
          </div>
        )}

        {probeOpen && (
          <div className="probe-overlay">
            <div className="probe-card">
              <div className="probe-head">
                <b>网页适配诊断</b>
                <div>
                  <button onClick={() => void copyProbe()}>复制</button>
                  <button onClick={() => setProbeOpen(false)}>关闭</button>
                </div>
              </div>
              <pre className="probe-body">
                {probeData ? JSON.stringify(probeData, null, 2) : "正在采集…"}
              </pre>
              <div className="probe-foot">同时保存在本机 app local data / probe.json</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- message views

function MessageItem({
  message,
  onAnswerClick,
}: {
  message: ChatMessage;
  onAnswerClick: (e: React.MouseEvent) => void;
}) {
  if (message.role === "user") {
    return (
      <div className="msg user">
        {message.attachmentName && (
          <span className="msg-attach">
            <FileIcon />
            {message.attachmentName}
          </span>
        )}
        <span className="msg-user-text">{message.text}</span>
      </div>
    );
  }

  if (message.error) {
    return (
      <AssistantRow>
        <div className="msg assistant error">
          <span className="err-badge">!</span>
          <span>{message.error}</span>
        </div>
      </AssistantRow>
    );
  }

  const thinkBlock = message.thinking ? (
    <details className="thinking">
      <summary>
        <span className="think-spark">
          <DeepThinkIcon />
        </span>
        深度思考过程
      </summary>
      <div className="thinking-body">{message.thinking}</div>
    </details>
  ) : null;

  if (message.html) {
    const clean = sanitize(message.html);
    if (clean.trim()) {
      return (
        <AssistantRow>
          <div className="msg assistant">
            {thinkBlock}
            <div className="answer-html" onClick={onAnswerClick} dangerouslySetInnerHTML={{ __html: clean }} />
          </div>
        </AssistantRow>
      );
    }
  }

  if (message.text) {
    const mdHtml = renderMarkdownLite(message.text);
    if (mdHtml.trim()) {
      return (
        <AssistantRow>
          <div className="msg assistant">
            {thinkBlock}
            <div className="answer-html" onClick={onAnswerClick} dangerouslySetInnerHTML={{ __html: mdHtml }} />
          </div>
        </AssistantRow>
      );
    }
  }

  return (
    <AssistantRow>
      <div className="msg assistant">
        <span className="plain-note">{message.stopped ? "（已停止生成）" : "（无内容）"}</span>
      </div>
    </AssistantRow>
  );
}

function AssistantRow({ children }: { children: ReactNode }) {
  return (
    <div className="msg-row">
      <span className="msg-avatar" aria-hidden="true">
        <WhaleLogo size={34} />
      </span>
      {children}
    </div>
  );
}

function ActiveMessage({ turn }: { turn: ActiveTurn }) {
  const waiting = !turn.answer;
  return (
    <AssistantRow>
      <div className="msg assistant">
        {turn.thinking && (
          <details className="thinking" open={!turn.answer}>
            <summary>
              <span className="think-spark">
                <DeepThinkIcon />
              </span>
              深度思考过程
            </summary>
            <div className="thinking-body">{turn.thinking}</div>
          </details>
        )}

        {waiting && (
          <div className="phase-line">
            <span className="spinner" />
            <span>
              {activeLabel(turn)}
              {turn.stopRequested ? " · 正在停止…" : ""}
            </span>
          </div>
        )}

        {turn.answer && (
          <div className="stream-text">
            {turn.answer}
            <span className="caret" />
          </div>
        )}
      </div>
    </AssistantRow>
  );
}

// ---------------------------------------------------------------- icons

function WhaleLogo({
  size = 24,
  status,
}: {
  size?: number;
  status?: "online" | "offline" | "connecting";
}) {
  return (
    <span
      className={`whale-logo${status ? ` status-${status}` : ""}`}
      style={{ width: size, height: size }}
      role="img"
      aria-label={status ? `鲸鱼娘，${status === "online" ? "已连接" : status === "offline" ? "未连接" : "连接中"}` : "鲸鱼娘"}
    >
      <img className="whale-body" src="/whale-body.png" alt="" draggable={false} />
      <img className="whale-bubble" src="/whale-bubble.png" alt="" draggable={false} />
    </span>
  );
}

function NewWindowIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none">
      <g stroke="#49341f" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M7 18.5 3 21V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v7.5a4 4 0 0 1-4 4Z M9 10.75h6m-3-3v6" />
      </g>
    </svg>
  );
}

function ExpandAllIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none">
      <g stroke="#49341f" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="7" height="7" rx="1.8" />
        <rect x="3" y="14" width="7" height="7" rx="1.8" />
        <rect x="14" y="3" width="7" height="7" rx="1.8" />
        <rect x="14" y="14" width="7" height="7" rx="1.8" />
      </g>
    </svg>
  );
}

function CollapseAllIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none">
      <g stroke="#49341f" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="m7 4 5 4.5L17 4M3 12h18M7 20l5-4.5 5 4.5" />
      </g>
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function MinusIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M5 12h14" />
    </svg>
  );
}

function ExternalIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 4h6v6M20 4l-9 9" />
      <path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />
    </svg>
  );
}

function PulseIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 12h4l2.2-5 4 10 2.2-5H21" />
    </svg>
  );
}

function PowerIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3v9" />
      <path d="M7.2 6.6a7.5 7.5 0 1 0 9.6 0" />
    </svg>
  );
}

function ListIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 6h11M9 12h11M9 18h11" />
      <path d="M4 6h.01M4 12h.01M4 18h.01" strokeWidth="2.6" />
    </svg>
  );
}

function ChevronDownIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 11a8 8 0 0 0-14.3-4.3L4 8.5" />
      <path d="M4 4v4.5h4.5" />
      <path d="M4 13a8 8 0 0 0 14.3 4.3L20 15.5" />
      <path d="M20 20v-4.5h-4.5" />
    </svg>
  );
}

function DeepThinkIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9.6 4.4A3.1 3.1 0 0 0 6.7 8a3 3 0 0 0-1.2 5.4 3.1 3.1 0 0 0 2.7 4.7 3 3 0 0 0 3.3 1.5V4.8a2.1 2.1 0 0 0-1.9-.4Z" />
      <path d="M14.4 4.4A3.1 3.1 0 0 1 17.3 8a3 3 0 0 1 1.2 5.4 3.1 3.1 0 0 1-2.7 4.7 3 3 0 0 1-3.3 1.5V4.8a2.1 2.1 0 0 1 1.9-.4Z" />
      <path d="M8.4 9.4c1 .2 1.8.8 2.2 1.7M15.6 9.4c-1 .2-1.8.8-2.2 1.7M8.8 14.3c.9 0 1.7.4 2.2 1.1M15.2 14.3c-.9 0-1.7.4-2.2 1.1" />
    </svg>
  );
}

function GlobeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.6 12h16.8" />
      <path d="M12 3.5c2.5 2.3 3.9 5.3 3.9 8.5s-1.4 6.2-3.9 8.5c-2.5-2.3-3.9-5.3-3.9-8.5s1.4-6.2 3.9-8.5Z" />
    </svg>
  );
}

function PaperclipIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20.5 11.5 12.2 19.8a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.4 8.4a1.7 1.7 0 0 1-2.4-2.4l7.6-7.6" />
    </svg>
  );
}

function UpIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 3 10.2 13.8" />
      <path d="M21 3 14.3 21l-4.1-8.2L2 8.7 21 3Z" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor">
      <rect x="7" y="7" width="10" height="10" rx="2" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" />
      <path d="M14 3v5h5" />
    </svg>
  );
}

function XIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}
