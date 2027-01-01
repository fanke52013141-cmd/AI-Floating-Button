import {Mascot} from "./Mascot"
import type {ReactNode} from "react"
import type {ChatMessage} from "./types"
import {invoke} from "@tauri-apps/api/core"
import DOMPurify from "dompurify"
import {marked} from "marked"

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

function renderMarkdownLite(text: string,agent=false): string {
  try {
    const html = marked.parse(text, { async: false, gfm: true, breaks: true }) as string;
    return agent ? DOMPurify.sanitize(sanitize(html),{FORBID_TAGS:["img","video","audio","source","object","embed","picture"]}) : sanitize(html);
  } catch {
    return "";
  }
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
import {MessageTools} from "./MessageTools"

export function MessageItem(props: {message: ChatMessage; children?: ReactNode; agent?: boolean}) {
  const {message:m}=props
  const body=<MessageBody {...props}/>
  if(m.error||!(m.text||m.html||m.attachmentName))return body
  return <MessageTools role={m.role}>{body}</MessageTools>
}

function MessageBody({
  message,
  children, agent=false,
}: {
  message: ChatMessage;
  children?: ReactNode; agent?:boolean;
}) {
  if (message.role === "user") {
    return (
      <div className="msg user" data-message-id={message.id}>
        {message.attachmentName && (
          <span className="msg-attach">
            <FileIcon />
            {message.attachmentName}
          </span>
        )}
        {message.text&&<span className="msg-user-text">{message.text}</span>}{children}
      </div>
    );
  }

  if (!message.text && children) return <AssistantRow><div className="msg assistant">{children}</div></AssistantRow>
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
    const mdHtml = renderMarkdownLite(message.text,agent);
    if (mdHtml.trim()) {
      return (
        <AssistantRow>
          <div className="msg assistant">
            {thinkBlock}
            <div className="answer-html" onClick={onAnswerClick} dangerouslySetInnerHTML={{ __html: mdHtml }} />{children}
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

export function StreamingAnswer({text}:{text:string}) {
  return <div className="answer-html streaming" onClick={onAnswerClick}
    dangerouslySetInnerHTML={{__html:renderMarkdownLite(text,true)}} />
}

export function AssistantRow({ children, thinking=false }: { children: ReactNode; thinking?:boolean }) {
  return (
    <div className="msg-row">
      {thinking && <span className="msg-avatar" aria-hidden="true">
        <WhaleLogo size={34} />
      </span>}
      {children}
    </div>
  );
}

export function WhaleLogo({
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

export function ExternalIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 4h6v6M20 4l-9 9" />
      <path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />
    </svg>
  );
}

export function ChevronDownIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}

export function DeepThinkIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9.6 4.4A3.1 3.1 0 0 0 6.7 8a3 3 0 0 0-1.2 5.4 3.1 3.1 0 0 0 2.7 4.7 3 3 0 0 0 3.3 1.5V4.8a2.1 2.1 0 0 0-1.9-.4Z" />
      <path d="M14.4 4.4A3.1 3.1 0 0 1 17.3 8a3 3 0 0 1 1.2 5.4 3.1 3.1 0 0 1-2.7 4.7 3 3 0 0 1-3.3 1.5V4.8a2.1 2.1 0 0 1 1.9-.4Z" />
      <path d="M8.4 9.4c1 .2 1.8.8 2.2 1.7M15.6 9.4c-1 .2-1.8.8-2.2 1.7M8.8 14.3c.9 0 1.7.4 2.2 1.1M15.2 14.3c-.9 0-1.7.4-2.2 1.1" />
    </svg>
  );
}

export function PaperclipIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20.5 11.5 12.2 19.8a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.4 8.4a1.7 1.7 0 0 1-2.4-2.4l7.6-7.6" />
    </svg>
  );
}

export function UpIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 3 10.2 13.8" />
      <path d="M21 3 14.3 21l-4.1-8.2L2 8.7 21 3Z" />
    </svg>
  );
}

export function StopIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor">
      <rect x="7" y="7" width="10" height="10" rx="2" />
    </svg>
  );
}

export function FileIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" />
      <path d="M14 3v5h5" />
    </svg>
  );
}

export function ComposerFrame({children,thinking,replying}:{children:ReactNode,thinking:boolean,replying:boolean}){
 return (
          <div className="composer-wrap">
            <Mascot thinking={thinking} replying={replying}/>
            <div className="composer">
              {children}
            </div>
          </div>
 )
}
