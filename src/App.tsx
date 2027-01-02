import {Peek} from './Peek'
import {usePack} from "./ipPack"
import {Design} from "./Design"
import {ComposerFrame,MessageItem,StreamingAnswer,AssistantRow,WhaleLogo,ExternalIcon,ChevronDownIcon,DeepThinkIcon,PaperclipIcon,UpIcon,StopIcon,FileIcon} from "./ChatUI"
import {usePrompts,visibleText} from './Prompts'
import './prompts.css'
import {GoldOrb,useProjects} from "./GoldOrb";
import {useLayoutEffect} from "react";
import {useAgent} from "./Agent";
import { useCallback, useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";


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
  const [edge,setEdge]=useState(0)
  const [revealed,reveal]=useState(false)
  const [moving,moveOrb]=useState(false)
  const [menuPlace,placeMenu]=useState({below:false,offset:0})
  const peek=!!edge&&!revealed&&!moving&&!expanded
  const pack=usePack()
  const returnTimer=useRef<number|null>(null)
  function stayOut(){
    if(returnTimer.current!==null)window.clearTimeout(returnTimer.current)
    returnTimer.current=null
  }
  useEffect(()=>()=>stayOut(),[])
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [page, setPage] = useState<PageState>(EMPTY_PAGE);
  const [chat, setChat] = useState<ChatState>({ messages: [], active: null });
  const [queued, setQueued] = useState<{ id: string; text: string; att: Attachment | null }[]>([]);
  const [draft, setDraft] = useState("");
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [modeBusy, setModeBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; level: string; id: number } | null>(null);
  const [probeData, setProbeData] = useState<unknown>(null);
  const [probeOpen, setProbeOpen] = useState(false);
  const [unread, setUnread] = useState(false);
  const [nearBottom, setNearBottom] = useState(true);
  const agent = useAgent(expanded);
  const [design,setDesign]=useState(false)
  const [finished,finish]=useState(false)
  const [more,setMore]=useState(false)
  const menuRoot=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    if(!more)return
    const close=()=>setMore(false)
    const outside=(e:PointerEvent)=>{if(!menuRoot.current?.contains(e.target as Node))close()}
    if(!expanded)close()
    document.addEventListener('pointerdown',outside,true)
    window.addEventListener('blur',close)
    return ()=>{document.removeEventListener('pointerdown',outside,true);window.removeEventListener('blur',close)}
  },[more,expanded])
  const ownsOrb = directory.some(p=>p.id===panelId && p.orbOwner);
  const jobs = useProjects(ownsOrb && (agent.on || !expanded));
  const projectRows = agent.on || jobs.some(j=>j.status==="进行中") ? jobs : [];
  const windowRows = directory.length>1 ? directory : [];
  const rowCount = projectRows.length+windowRows.length;
  const liveIds = jobs.filter(j=>j.status==="进行中").map(j=>j.id);
  if(chat.active) liveIds.push("web");
  const wasBusy=useRef(false)
  const working=liveIds.length>0
  useEffect(()=>{
    const complete=wasBusy.current&&!working&&(unread||jobs.some(j=>j.status==='已完成'))
    wasBusy.current=working
    finish(complete)
    if(complete){const t=setTimeout(()=>finish(false),2600);return ()=>clearTimeout(t)}
  },[working])
  const [query,setQuery]=useState("");
  const [convOpen, setConvOpen] = useState(false);
  const [convs, setConvs] = useState<ConversationItem[]>([]);
  const [convLoading, setConvLoading] = useState(false);
  const [convError, setConvError] = useState("");
  const [convSwitching, setConvSwitching] = useState(false);
  const [convSwitchingHref, setConvSwitchingHref] = useState("");

  const expandedRef = useRef(expanded);
  const chatHrefRef = useRef("");
  const closingRef = useRef(false);
  const convOpenRef = useRef(convOpen);
  const convSwitchingRef = useRef(convSwitching);
  const convTimeoutRef = useRef<number | null>(null);
  const switchTimeoutRef = useRef<number | null>(null);
  const toastTimer = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const nearBottomRef = useRef(true);
  const questionAnchorIdRef = useRef<string | null>(null);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const pickingFileRef = useRef(false);
  const blurGuardUntilRef = useRef(0);
  const dragRef = useRef({ x: 0, y: 0, grabX:0,grabY:0,active: false, moved: false });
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

  const prompts=usePrompts(taRef,draft,setDraft,m=>showToast(m,"error"))
  // ------------------------------------------------------------ bootstrap + events
  useEffect(() => {
    let disposed = false;

    const panelWindow = getCurrentWindow();
    const unlisteners: Promise<UnlistenFn>[] = [];
    unlisteners.push(panelWindow.listen<number>("dsf-orb-edge",e=>{
      stayOut();moveOrb(false);setEdge(e.payload);reveal(false)
    }))
    unlisteners.push(panelWindow.listen<{below:boolean,offset:number}>("dsf-orb-menu-layout",e=>placeMenu(e.payload)))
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
          questionAnchorIdRef.current = null;
          chatHrefRef.current = "";
          prompts.openChat();
          setChat({ messages: [], active: null });
          setQueued([]);
          nearBottomRef.current = true;
          setNearBottom(true);
          invoke("update_panel_title", { title: "新对话" }).catch(() => {});
          setConvOpen(false);
          setDraft("");
          setAttachment(null);
          setConvs(prev=>prev.map(c=>({...c,active:false})));
          requestAnimationFrame(()=>taRef.current?.focus());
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
            text: m.role==="user"?visibleText(m.text||""):m.text||"",
            html: m.role === "assistant" && m.html ? m.html : undefined,
          }));
          questionAnchorIdRef.current = null;
          prompts.openChat(p.href);
          setChat({ messages: mapped, active: null });
          setQueued([]);
          if (chatHrefRef.current !== (p.href || "")) {
            setDraft("");
            setAttachment(null);
          }
          chatHrefRef.current = p.href || "";
          setConvs((prev) => prev.map((c) => ({ ...c, active: c.href === p.href })));
          setConvOpen(false);
          nearBottomRef.current = true;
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
        stayOut();reveal(false);moveOrb(false);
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
        setEdge(st.orbEdge||0);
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

  // escape closes the history page first, otherwise collapses the panel
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !expandedRef.current) return;
      if(more){setMore(false);return}
      if(design){setDesign(false);return}
      if (agent.escape()) return;
      if (convOpenRef.current) {
        if (!convSwitchingRef.current) setConvOpen(false);
        return;
      }
      collapseAnimated();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [convOpen,agent,more,design]);

  // 多窗口同时展开时不能因焦点切换而自动收起；Esc 仍可收起当前窗口。
  const scrollToBottom = (smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };

  // Let the newest question rise only as far as the top of the reading area.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!expanded || agent.on || !el) return;
    const align = () => {
      const id = questionAnchorIdRef.current;
      if (!id) {
        if (nearBottomRef.current) el.scrollTop = el.scrollHeight;
        return;
      }
      const question = el.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
      if (!question) return;
      el.scrollTop = Math.max(0, el.scrollTop + question.getBoundingClientRect().top - el.getBoundingClientRect().top - 16);
      const near = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      nearBottomRef.current = near;
      setNearBottom(near);
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(el);
    const end = el.querySelector('.messages-end');
    if (end?.previousElementSibling) observer.observe(end.previousElementSibling);
    return () => observer.disconnect();
  }, [chat, expanded, agent.on]);

  function readManually() {
    questionAnchorIdRef.current = null;
    nearBottomRef.current = false;
  }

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

  const creatingPanel=useRef(false)
  async function handleCreatePanel() {
    if(creatingPanel.current)return
    creatingPanel.current=true
    try {
      await invoke<string>("create_panel");
    } catch (e) {
      showToast(String(e), "error");
    } finally { creatingPanel.current=false }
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
      if (ownsOrb) {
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
    if(peek||moving||dragRef.current.active)return;
    if (rowCount > 1 && !directoryOpenRef.current) {
      directoryOpenRef.current = true;
      invoke("show_orb_directory",{rows:rowCount}).catch((error) => {
        directoryOpenRef.current = false;
        setDirectoryOpen(false);
        showToast(String(error), "error");
      });
    }
  }

  function hideOrbDirectory(e: React.PointerEvent<HTMLDivElement>) {
    directoryPointerRef.current = { x: e.screenX, y: e.screenY };
    cancelOrbDirectoryHide();
    if(edge&&revealed&&!moving){
      stayOut()
      returnTimer.current=window.setTimeout(()=>reveal(false),1200)
    }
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

  async function closePanel() {
    try {
      await invoke("close_panel");
    } catch (e) {
      showToast(String(e), "error");
    }
  }

  // ------------------------------------------------------------ orb drag / click
  function onOrbPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    stayOut();
    const rect=e.currentTarget.getBoundingClientRect()
    dragRef.current = { x:e.screenX,y:e.screenY,grabX:peek?60:e.clientX-rect.left+12,grabY:e.clientY-rect.top+12,active:true,moved:false };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  }

  function onOrbPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    if (!d.active) return;
    if ((e.buttons & 1) === 0) {
      d.active = false;
      return;
    }
    if (Math.abs(e.screenX - d.x) + Math.abs(e.screenY - d.y) > 5) {
      d.active = false;
      d.moved = true;
      blurGuardUntilRef.current = Date.now() + 2000;
      moveOrb(true);cancelOrbDirectoryHide()
      invoke("drag_orb",{grabX:d.grabX,grabY:d.grabY}).catch(()=>moveOrb(false))
    }
  }

  function onOrbPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    if (!d.active) return;
    d.active = false;
    if (!d.moved && e.button === 0) {
      if(peek){reveal(true);return}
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

  async function sendNow(rawText: string, att: Attachment | null, restoreOnError: boolean) {
    if (!page.loggedIn) {
      showToast("请先登录 DeepSeek", "error");
      return;
    }
    if (!page.composer) {
      showToast("没有找到 DeepSeek 输入框，请点右上角打开网页查看", "error");
      return;
    }
    let text = rawText.trim();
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
    questionAnchorIdRef.current = userMsg.id;
    nearBottomRef.current = true;
    if (restoreOnError) {
      setDraft("");
      setAttachment(null);
    }
    setNearBottom(true);

    const channel = new Channel<StreamEvent>();
    const turn=prompts.prepare(text)
    channel.onmessage = (evt) => {
      if(evt.type==="sent"||evt.type==="done"&&!evt.stopped)turn.ack(evt.href)
      handleStreamEvent(evt,localId)
    }

    try {
      const rid = await invoke<string>("chat_send", {
        payload: {
          text:turn.text,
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
      if (restoreOnError) {
        setDraft(text === DEFAULT_DOC_PROMPT && att ? "" : text);
        if (att) setAttachment(att);
        showToast(String(e), "error");
      } else {
        setDraft((d) => d || (text === DEFAULT_DOC_PROMPT && att ? "" : text));
        setAttachment((a) => a || att);
        showToast("追加消息发送失败，已放回输入框：" + String(e), "error");
      }
    }
  }

  function handleSend() {
    if (!page.loggedIn) {
      showToast("请先登录 DeepSeek", "error");
      return;
    }
    if (!page.composer) {
      showToast("没有找到 DeepSeek 输入框，请点右上角打开网页查看", "error");
      return;
    }
    if (chat.active) {
      const text = draft.trim();
      const att = attachment;
      if (!text && !att) return;
      setQueued((q) => [...q, { id: uid("q"), text, att }]);
      setDraft("");
      setAttachment(null);
      showToast("已追加到队列，当前回复结束后自动发送", "info");
      return;
    }
    void sendNow(draft, attachment, true);
  }

  useEffect(() => {
    if (chat.active || !queued.length || !page.loggedIn || !page.composer) return;
    const next = queued[0];
    setQueued((q) => q.slice(1));
    void sendNow(next.text, next.att, false);
  }, [chat.active, queued, page.loggedIn, page.composer]);

  async function handleStop() {
    try {
      await invoke("stop_generation");
    } catch (e) {
      showToast(String(e), "error");
    }
  }

  async function handleNewChat() {
    if(agent.on){agent.fresh();return}
    if(convSwitching)return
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
    if(convOpen){if(!convSwitching)setConvOpen(false);return}
    setQuery("");setConvOpen(true);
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
    const nextNearBottom = dist < 2;
    nearBottomRef.current = nextNearBottom;
    setNearBottom(nextNearBottom);
  }

  function onDraftKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if(prompts.handleKey(e))return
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

  const matches=convOpen?convs.filter(c=>c.title.toLowerCase().includes(query.trim().toLowerCase())):[];
  const canSend = draft.trim().length > 0 || !!attachment;
  const modeDisabled = !page.loggedIn || !page.composer || !!chat.active;

  if (!expanded) {
    return (
      <div
      ref={orbLayerRef}
      className={`orb-layer${directoryOpen ? " has-directory" : ""}`}
      style={directoryOpen&&menuPlace.below?{flexDirection:"column-reverse",justifyContent:"flex-end",paddingTop:12}:undefined}
      onPointerEnter={e=>{stayOut();trackDirectoryPointer(e)}}
      onPointerMove={trackDirectoryPointer}
      onPointerLeave={hideOrbDirectory}
    >
        {directoryOpen && (
          <section className="orb-directory" aria-label="悬浮对话目录">
            <div className="orb-directory-head">
              <span>{projectRows.length?"项目与会话":"悬浮对话"}</span>
            </div>
            <div className="orb-directory-list">
              {projectRows.map(j=><button className="orb-directory-item" key={j.id} onClick={()=>{agent.openProject(j.id,j.sid);void handleExpand()}}>
                 <span className="directory-title">{j.name}</span>
                 <span style={{fontSize:12,color:"#111"}}>{j.status}</span>
                </button>)}
              {windowRows.map((item, index) => (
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
          className={'orb'+(working?' working':'')+(peek?(edge<0?' tucked left':' tucked right'):(edge&&!moving?' emerging':''))}
          style={directoryOpen?{marginRight:menuPlace.offset}:undefined}
          aria-label={peek?'展开悬浮球':'打开对话'}
          onPointerEnter={showOrbDirectory}
          onPointerDown={onOrbPointerDown}
          onPointerMove={onOrbPointerMove}
          onPointerUp={onOrbPointerUp}
          onPointerCancel={() => { dragRef.current.active = false; }}
          onLostPointerCapture={() => { dragRef.current.active = false; }}
          onContextMenu={(e) => {
            e.preventDefault();
            void handleExpand();
          }}
        >
          {peek&&<Peek pack={pack} side={edge<0?'peek-left':'peek-right'}/>}
          <WhaleLogo role={working?"working":finished?"done":"orb"} size={96} status={mascotStatus} />
          <GoldOrb ids={liveIds}/>
          {unread && <span className="orb-unread" />}
        </div>
      </div>
    );
  }

  return (
    <div className={`app${closing ? " closing" : ""}`}>
      <div className="panel" onDoubleClick={e=>{
        if(e.button===0 && (e.target as Element).closest('.composer-peek')){
          e.preventDefault()
          collapseAnimated()
        }
      }}>
        {["n","s","w","e","nw","ne","sw","se"].map(edge => (
          <div key={edge} className={`resize-edge edge-${edge}`} onPointerDown={event => {
            if (event.button !== 0) return;
            event.preventDefault();
            void invoke("resize_panel", {edge}).catch(e=>showToast(String(e),"error"));
          }} />
        ))}
        <header className="titlebar" onClickCapture={e=>{if(!(e.target as Element).closest('.window-more'))setDesign(false)}} onPointerDown={onTitlebarPointerDown}>
          <div className="brand">
            <span className={`brand-logo ${connClass}`} aria-label={`连接状态：${connText}`}>
              <WhaleLogo size={35} status={mascotStatus} />
            </span>
            <div className="brand-actions">
              <button className="tbtn" aria-label="全新对话" onClick={() => void handleNewChat()}>
                <NewChatIcon />
              </button>
              <button className="tbtn" aria-label="新建对话弹窗" onClick={() => void handleCreatePanel()}>
                <NewWindowIcon />
              </button>
            </div>
          </div>
          <div className="title-actions">
            <button className={'tbtn agent-toggle '+(agent.on?'active':'')} aria-pressed={agent.on} onClick={()=>{setConvOpen(false);agent.toggle()}} aria-label="Agent">
              <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <rect x="2.5" y="7.5" width="19" height="13" rx="6.5"/>
                <circle cx="12" cy="2.8" r="1.3"/><path d="M12 7V4m-4 9v1m8-1v1"/>
              </svg>
            </button>
            <button className="tbtn" aria-label={agent.on?"项目与会话":"对话历史"} onClick={agent.on?agent.show:handleOpenConversations}>
              <ListIcon />
            </button>
            <div ref={menuRoot} className="window-more" onPointerDown={e=>e.stopPropagation()}>
              <button className="tbtn" aria-label="设置" aria-expanded={more} onClick={()=>setMore(!more)}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 2h4l.7 2.6 2 .99 2.6-.8 2 3.45-1.9 2V14l1.9 1.8-2 3.45-2.6-.8-2 .99L14 22h-4l-.7-2.56-2-.99-2.6.8-2-3.45L4.6 14v-3.76l-1.9-2 2-3.45 2.6.8 2-.99Z"/><circle cx="12" cy="12" r="3.4"/></svg>
              </button>
              {more&&<div className="window-options" role="group" aria-label="窗口设置" onClick={()=>setMore(false)}>
                <button onClick={()=>setDesign(true)}><svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 0 18c2 0 2.5-1.5 1.6-3.1-1-1.8.3-3.3 2-3.3H18c5 0 4-11.6-6-11.6Z"/><circle cx="7" cy="11" r=".7"/><circle cx="11" cy="7.5" r=".7"/><circle cx="16" cy="9" r=".7"/></svg>形象设计</button>
                <hr/>
                <button onClick={()=>void invoke("resize_panel",{edge:"reset"}).catch(e=>showToast(String(e),"error"))}>
                  <svg viewBox="0 0 24 24"><path d="M3 3l6 6M4 9h5V4m12-1-6 6m0-5v5h5M3 21l6-6m-5 0h5v5m12 1-6-6m0 5v-5h5"/></svg>默认尺寸
                </button>
                <button onClick={()=>void invoke("resize_panel",{edge:"reading"}).catch(e=>showToast(String(e),"error"))}>
                  <svg viewBox="0 0 24 24"><path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14"/></svg>阅读尺寸
                </button>
                <button onClick={collapseAnimated}><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M7 12h10"/></svg>收起本窗</button>
                <hr/>
                <button onClick={()=>void handleExpandAll()}><ExpandAllIcon/>平铺全部</button>
                <button onClick={()=>void handleCollapseAll()}><CollapseAllIcon/>全部收起</button>
              </div>}
            </div>
            <button className="tbtn power" aria-label="关闭当前悬浮窗" onClick={() => void closePanel()}>
              <PowerIcon />
            </button>
          </div>
        </header>

        {design&&<Design close={()=>setDesign(false)}/>}
        {agent.on?agent.view:<div style={{display:convOpen?"none":"contents"}}>
        <div className="messages-wrap">
          <div className="messages" ref={scrollRef} onScroll={onMessagesScroll} onWheel={readManually} onTouchMove={readManually} onPointerDown={e=>{if(e.target===e.currentTarget)readManually()}} onKeyDown={e=>{if(["PageUp","PageDown","Home","End","ArrowUp","ArrowDown"].includes(e.key))readManually()}}>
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

            {chat.messages.map((m) => (
              <MessageItem key={m.id} message={m} />
            ))}

            {chat.active && <ActiveMessage turn={chat.active} />}

            <div className="messages-end" />
          </div>

          {!nearBottom && (chat.messages.length > 0 || chat.active) && (
            <button
              className="to-bottom"
              aria-label="回到底部"
              onClick={() => {
                setNearBottom(true);
                questionAnchorIdRef.current = null;
                nearBottomRef.current = true;
                scrollToBottom(true);
              }}
            >
              <ChevronDownIcon />
            </button>
          )}
        </div>

        <footer className="composer-area">
          {queued.length > 0 && (
            <div className="queue-hint" role="status">
              已追加 {queued.length} 条消息，当前回复结束后自动发送
            </div>
          )}
          {attachment && (
            <div className="attach-row">
              <span className="attach-chip">
                <FileIcon />
                <span className="attach-name">{attachment.name}</span>
                <button
                  className="attach-x"
                  aria-label="移除附件"
                  onClick={() => setAttachment(null)}
                >
                  <XIcon />
                </button>
              </span>
            </div>
          )}

          <ComposerFrame files={{
            accept: ([path])=>{
              if(attachment&&attachment.path!==path){showToast("请先移除已有附件，再拖入新文件","error");return}
              setAttachment({path,name:baseName(path)})
            },
            reject: message=>showToast(message,"error")
          }} thinking={!!chat.active&&!chat.active.answer} replying={!!chat.active?.answer}>
            {prompts.bar(!!chat.active)}
            <textarea
              ref={taRef}
              className="composer-input"
              value={draft}
              onChange={(e) => {setDraft(e.target.value);prompts.scan(e.target)}}
              onClick={e=>prompts.scan(e.currentTarget)}
              onKeyUp={e=>{if(["ArrowLeft","ArrowRight","Home","End"].includes(e.key))prompts.scan(e.currentTarget)}}
              onBlur={prompts.close}
              onKeyDown={onDraftKeyDown}
              rows={1}
              placeholder="给 DeepSeek 发送消息"
              spellCheck={false}
            />

            <div className="composer-bar">
              <div className="modes">
                <button
                  className={`mode-pill icon-only${page.deepThink ? " on" : ""}${modeBusy === "deepThink" ? " pending" : ""}`}
                  disabled={modeDisabled || !!modeBusy || (page.loggedIn && !page.deepThinkFound)}
                  onClick={() => void toggleMode("deepThink")}
                  aria-label="深度思考"
                  aria-pressed={!!page.deepThink}
                >
                  <DeepThinkIcon />
                </button>
                <button
                  className={`mode-pill icon-only${page.smartSearch ? " on" : ""}${modeBusy === "smartSearch" ? " pending" : ""}`}
                  disabled={modeDisabled || !!modeBusy || (page.loggedIn && !page.smartSearchFound)}
                  onClick={() => void toggleMode("smartSearch")}
                  aria-label="联网搜索"
                  aria-pressed={!!page.smartSearch}
                >
                  <GlobeIcon />
                </button>
                {prompts.button(!!chat.active)}
              </div>

              <div className="composer-right">
                <button
                  className="icon-btn"
                  aria-label="添加文档" aria-pressed={!!attachment}
                  onClick={() => void handlePickFile()}
                >
                  <PaperclipIcon />
                </button>
                <button
                  className={"send-btn" + (chat.active && !canSend ? " stop" : "")}
                  aria-label={canSend ? (chat.active ? "追加发送" : "发送") : chat.active ? "停止生成" : "发送"}
                  title={canSend ? (chat.active ? "追加发送，当前回复结束后自动发送" : "发送") : chat.active ? "停止生成" : "发送"}
                  disabled={!chat.active && !canSend}
                  onClick={() => {
                    if (canSend) void handleSend();
                    else if (chat.active) void handleStop();
                  }}
                >
                  {chat.active && !canSend ? <StopIcon /> : <UpIcon />}
                </button>
              </div>
            </div>
          </ComposerFrame>
        </footer></div>}

        {convOpen && !agent.on && (
          <section className="ag" aria-label="对话历史">
              <div className="ag-row ag-heading">
                <b>对话历史</b>
                <div className="ag-tools" role="group" aria-label="历史操作">
                  <button
                    className={`tbtn ag-icon${convLoading ? " spinning" : ""}`}
                    aria-label="刷新列表"
                    onClick={() => requestConversations()}
                    disabled={convLoading || convSwitching}
                  >
                    <RefreshIcon />
                  </button>
                  <button
                    className="tbtn ag-icon"
                    aria-label="关闭"
                    onClick={() => setConvOpen(false)}
                    disabled={convSwitching}
                  >
                    <XIcon />
                  </button>
                </div>
              </div>

              <input type="search" aria-label="搜索对话" placeholder="搜索对话" value={query} onChange={e=>setQuery(e.target.value)} />
              <div className="ag-scroll">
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
                {!convLoading && !convError && convs.length>0 && !matches.length && <p>没有匹配的对话</p>}
                {matches.map(c => {
                  const isSwitching = convSwitching && convSwitchingHref === c.href;
                  return (
                    <button
                      key={c.href}
                      className={c.active?"ag-session selected":"ag-session"} aria-current={c.active || undefined}
                      title={c.title}
                      disabled={convSwitching}
                      onClick={() => void chooseConversation(c)}
                    >
                      {c.title}{isSwitching && <span className="spinner" />}
                    </button>
                  );
                })}
              </div>
          </section>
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

function ActiveMessage({ turn }: { turn: ActiveTurn }) {
  const waiting = !turn.answer;
  const onlyWaiting = waiting && !turn.thinking;
  return (
    <AssistantRow thinking={waiting}>
      <div className={`msg assistant${onlyWaiting ? " is-waiting-only" : ""}`}>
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
          <StreamingAnswer text={turn.answer} />
        )}
      </div>
    </AssistantRow>
  );
}

// ---------------------------------------------------------------- icons

function NewWindowIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M15 9c0 3.5-3 6-6.8 6l-4 2 .9-3.3A5.6 5.6 0 0 1 2 9c0-3.3 3-6 6.5-6S15 5.7 15 9Z"/>
    <path d="M16.6 8C20 8.6 22 11 22 14a6 6 0 0 1-3 5l.8 2.4-4-1.6a7 7 0 0 1-6.2-3"/>
  </svg>
}

function NewChatIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M22 11c0 4.7-4.4 8.5-10 8.5q-1.4 0-2.6-.3L4 21.5l1.3-4.2A8 8 0 0 1 2 11c0-4.7 4.4-8.5 10-8.5S22 6.3 22 11ZM9 11h6m-3-3v6"/>
  </svg>
}

function ExpandAllIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none">
      <g stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3.3" y="3.3" width="6.8" height="6.8" rx="1.8" />
        <rect x="13.9" y="3.3" width="6.8" height="6.8" rx="1.8" />
        <rect x="3.3" y="13.9" width="6.8" height="6.8" rx="1.8" />
        <rect x="13.9" y="13.9" width="6.8" height="6.8" rx="1.8" />
      </g>
    </svg>
  );
}

function CollapseAllIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none">
      <rect className="icon-card-back" x="8.4" y="3.2" width="12" height="12" rx="2.8" />
      <rect className="icon-card-front" x="3.3" y="7.3" width="12.8" height="12.8" rx="2.8" />
      <path d="M7.7 13.7h4" />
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

function GlobeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.6 12h16.8" />
      <path d="M12 3.5c2.5 2.3 3.9 5.3 3.9 8.5s-1.4 6.2-3.9 8.5c-2.5-2.3-3.9-5.3-3.9-8.5s1.4-6.2 3.9-8.5Z" />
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
