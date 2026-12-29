"use client";
import { useState, useEffect, useRef, useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import Image from "next/image";
import Link from "next/link";
import { ArrowLeft, Send, ThumbsUp, ThumbsDown, MessageCircle, Mail } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { askAssistant } from "@/lib/api";
import { bestAnswer, supportLinks, SUPPORT_EMAIL, TOPICS, type Topic } from "@/lib/assistant";

// The answers come from search_knowledge() in the database (no AI provider). A "fallback" message
// is shown when nothing matches or the search fails: built-in answers and how to reach a person.
type Msg = { id: string; role: "user" | "assistant"; content: string; thumbs?: "up" | "down" | null; fallback?: boolean };

const QUICK_REPLIES = ["book", "pricing", "register", "safety"] as const;
const SEARCH_TIMEOUT_MS = 12_000;
const SUPPORT_WHATSAPP = process.env.NEXT_PUBLIC_SUPPORT_WHATSAPP ?? "";

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

export default function AssistantPage() {
  const t = useTranslations();
  const locale = useLocale();
  const { session } = useAuth();
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [typing, setTyping] = useState(false);
  const [offline, setOffline] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const support = supportLinks(SUPPORT_WHATSAPP, t("assistant.whatsappText"));

  useEffect(() => {
    setOffline(!navigator.onLine);
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, typing]);

  const add = useCallback((role: Msg["role"], content: string, fallback = false) => {
    setMessages((m) => [...m, { id: crypto.randomUUID(), role, content, thumbs: role === "assistant" ? null : undefined, fallback }]);
  }, []);

  const send = useCallback(
    async (text: string) => {
      const q = text.trim();
      if (!q || typing) return;
      add("user", q);
      setInput("");
      if (!navigator.onLine) {
        add("assistant", t("assistant.offlineReply"), true);
        return;
      }
      setTyping(true);
      try {
        const hit = bestAnswer(await withTimeout(askAssistant(q, locale), SEARCH_TIMEOUT_MS), locale);
        if (hit) add("assistant", hit.content);
        else add("assistant", t("assistant.noMatch"), true);
      } catch {
        add("assistant", t("assistant.unavailable"), true);
      } finally {
        setTyping(false);
      }
    },
    [t, locale, typing, add],
  );

  // Built-in answers need no network.
  const showTopic = (k: Topic) => {
    add("user", t(`assistant.topics.${k}.label`));
    add("assistant", t(`assistant.topics.${k}.answer`));
  };

  const thumb = (id: string, dir: "up" | "down") => {
    setMessages((m) => m.map((msg) => (msg.id === id ? { ...msg, thumbs: msg.thumbs === dir ? null : dir } : msg)));
  };

  const quick = (key: (typeof QUICK_REPLIES)[number]) => {
    void send(t(`assistant.quick.${key}`));
  };

  return (
    <div className="h-dvh bg-ivory flex flex-col">
      <header className="bg-forest text-white px-4 h-16 flex items-center gap-3 shrink-0">
        <Link href={`/${locale}${session ? "/dashboard" : ""}`} className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 !text-white hover:bg-white/20" aria-label={t("common.back")}>
          <ArrowLeft className="w-5 h-5" />
        </Link>
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white">
          <Image src="/brand/logo-mark.png" alt="" width={28} height={28} />
        </span>
        <div className="flex-1">
          <h1 className="text-base font-bold text-white leading-tight">{t("assistant.title")}</h1>
          <p className="text-xs text-white/60">{offline ? t("assistant.offline") : t("assistant.subtitle")}</p>
        </div>
        <MessageCircle className="w-5 h-5 text-orange" />
      </header>

      <div className="flex-1 overflow-y-auto p-4 space-y-3" aria-live="polite">
        {messages.length === 0 && (
          <div className="text-center text-charcoal/50 text-sm mt-10">
            <p className="mb-4">{t("assistant.welcome")}</p>
            <div className="flex flex-wrap gap-2 justify-center">
              {QUICK_REPLIES.map((k) => (
                <button key={k} onClick={() => quick(k)} className="px-4 py-2.5 rounded-full border border-green/30 bg-white text-sm font-semibold text-green hover:bg-green hover:text-white transition">
                  {t(`assistant.quick.${k}`)}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m) => (
          <div key={m.id} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
            <div
              data-testid={m.role === "assistant" ? "assistant-answer" : undefined}
              className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm ${m.role === "user" ? "bg-green text-white rounded-br-md" : "bg-white text-charcoal border border-grey rounded-bl-md"}`}
            >
              <div className="whitespace-pre-wrap">{m.content}</div>
              {m.fallback && (
                <div className="mt-3 space-y-3">
                  <div className="flex flex-wrap gap-2">
                    {TOPICS.map((k) => (
                      <button key={k} onClick={() => showTopic(k)} className="px-3 py-2 rounded-full border border-green/30 bg-white text-xs font-semibold text-green hover:bg-green hover:text-white transition">
                        {t(`assistant.topics.${k}.label`)}
                      </button>
                    ))}
                  </div>
                  <div className="rounded-xl bg-ivory p-3">
                    <p className="font-semibold">{t("assistant.talkHuman")}</p>
                    <p className="text-xs text-charcoal/60 mt-0.5">{t("assistant.humanHint", { whatsapp: support.whatsapp ? "yes" : "no" })}</p>
                    <div className="flex flex-wrap gap-2 mt-2">
                      <a href={support.email} className="inline-flex items-center gap-1.5 h-10 px-3 rounded-full border border-grey bg-white text-xs font-semibold text-green">
                        <Mail className="w-4 h-4" /> {t("assistant.emailUs", { email: SUPPORT_EMAIL })}
                      </a>
                      {support.whatsapp && (
                        <a href={support.whatsapp} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 h-10 px-3 rounded-full border border-grey bg-white text-xs font-semibold text-green">
                          <MessageCircle className="w-4 h-4" /> {t("assistant.whatsappUs")}
                        </a>
                      )}
                    </div>
                  </div>
                </div>
              )}
              {m.role === "assistant" && !m.fallback && (
                <div className="flex gap-2 mt-1">
                  <button onClick={() => thumb(m.id, "up")} aria-pressed={m.thumbs === "up"} className={`w-6 h-6 flex items-center justify-center ${m.thumbs === "up" ? "text-green" : "text-charcoal/40"}`}>
                    <ThumbsUp className="w-3 h-3" />
                  </button>
                  <button onClick={() => thumb(m.id, "down")} aria-pressed={m.thumbs === "down"} className={`w-6 h-6 flex items-center justify-center ${m.thumbs === "down" ? "text-orange" : "text-charcoal/40"}`}>
                    <ThumbsDown className="w-3 h-3" />
                  </button>
                </div>
              )}
            </div>
          </div>
        ))}

        {typing && (
          <div className="flex justify-start">
            <div className="bg-white border border-grey rounded-2xl px-4 py-3">
              <span className="inline-flex gap-1">
                <span className="w-2 h-2 rounded-full bg-charcoal/40 animate-bounce" />
                <span className="w-2 h-2 rounded-full bg-charcoal/40 animate-bounce" style={{ animationDelay: "0.1s" }} />
                <span className="w-2 h-2 rounded-full bg-charcoal/40 animate-bounce" style={{ animationDelay: "0.2s" }} />
              </span>
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <div className="p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] border-t border-grey bg-white shrink-0">
        {offline && <div className="text-xs text-orange mb-1">{t("assistant.offline")}</div>}
        <div className="flex gap-2">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void send(input)}
            maxLength={300}
            placeholder={t("assistant.placeholder")}
            aria-label={t("assistant.placeholder")}
            className="flex-1 h-12 border border-grey rounded-full px-4 text-[15px] focus:outline-none focus:border-green focus:ring-4 focus:ring-green/10"
          />
          <button onClick={() => void send(input)} disabled={typing} aria-label={t("assistant.send")} className="h-12 w-12 flex items-center justify-center bg-green text-white rounded-full disabled:opacity-50">
            <Send className="w-4 h-4" />
          </button>
        </div>
        <div className="mt-1 flex flex-wrap gap-x-3 text-xs">
          <a href={support.email} className="text-green inline-block">
            {t("assistant.talkHuman")} · {SUPPORT_EMAIL}
          </a>
          {support.whatsapp && (
            <a href={support.whatsapp} target="_blank" rel="noreferrer" className="text-green inline-block">
              {t("assistant.whatsappUs")}
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
