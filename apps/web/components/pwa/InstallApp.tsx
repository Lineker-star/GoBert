"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Download, Monitor, Share, Smartphone, SquarePlus, X } from "lucide-react";
import { Modal, cx } from "@/components/ui/primitives";
import { ANDROID_APP } from "@/lib/app-release";

type BIPEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
type Platform = "android" | "ios" | "desktop";

// The browser fires beforeinstallprompt once, early — keep it in a module-level store.
let deferred: BIPEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as BIPEvent;
    emit();
  });
  window.addEventListener("appinstalled", () => {
    installed = true;
    deferred = null;
    emit();
  });
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** True inside the Android app, or when launched from a home-screen icon. */
function isStandalone() {
  return window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function detectPlatform(): Platform {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return "android";
  if (/iphone|ipad|ipod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return "ios";
  return "desktop";
}

export function useInstallApp() {
  const canPrompt = useSyncExternalStore(subscribe, () => !!deferred, () => false);
  const done = useSyncExternalStore(subscribe, () => installed, () => false);
  // null until mounted: the server can't know the device, and guessing would flash the wrong button.
  const [platform, setPlatform] = useState<Platform | null>(null);
  const [standalone, setStandalone] = useState(false);
  useEffect(() => {
    setPlatform(detectPlatform());
    setStandalone(isStandalone());
  }, []);

  /** Browser-native install ("web app"). False when this browser offers no prompt. */
  const promptInstall = async (): Promise<boolean> => {
    if (!deferred) return false;
    const e = deferred;
    deferred = null; // an install prompt can only be used once
    emit();
    await e.prompt();
    await e.userChoice.catch(() => undefined);
    return true;
  };

  return { available: platform !== null && !standalone && !done, platform, canPrompt, promptInstall };
}

function Step({ n, children }: { n: React.ReactNode; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-green/10 font-bold text-green">{n}</span>
      <span className="pt-1">{children}</span>
    </li>
  );
}

/**
 * Install button.
 *  - Android: a plain link to the .apk, so one tap starts the download; the installation
 *    steps open alongside.
 *  - iPhone/iPad: "Add to Home Screen" steps (iOS cannot install .apk files).
 *  - Computer: the browser's own install prompt, or the steps plus the Android download.
 */
export function InstallAppButton({ variant = "sidebar", className }: { variant?: "sidebar" | "card" | "compact" | "icon"; className?: string }) {
  const t = useTranslations("install");
  const locale = useLocale();
  const { available, platform, canPrompt, promptInstall } = useInstallApp();
  const [help, setHelp] = useState(false);
  if (!available || !platform) return null;

  const android = platform === "android";
  const size = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(ANDROID_APP.bytes / 1_000_000);
  const label = android ? t("ctaAndroid") : t("cta");

  const onClick = async () => {
    if (platform === "desktop" && (await promptInstall())) return;
    setHelp(true);
  };
  // Android follows the link (the download); the steps open at the same time.
  const action = android ? { href: ANDROID_APP.url, download: ANDROID_APP.fileName, onClick: () => setHelp(true) } : null;

  const trigger = (cls: string, content: React.ReactNode, aria?: string) =>
    action ? (
      <a {...action} className={cls} aria-label={aria}>
        {content}
      </a>
    ) : (
      <button type="button" onClick={onClick} className={cls} aria-label={aria}>
        {content}
      </button>
    );

  return (
    <>
      {variant === "card" ? (
        <div className={cx("flex items-center gap-3 rounded-2xl bg-forest p-4 text-white", className)}>
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/10">
            <Download className="w-5 h-5 text-orange" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-white">{t("title")}</p>
            <p className="text-xs text-white/70">{android ? t("androidSubtitle", { size }) : t("subtitle")}</p>
          </div>
          {trigger("inline-flex h-10 shrink-0 items-center rounded-xl bg-orange px-3.5 text-sm font-bold text-white transition hover:brightness-95 active:scale-[0.98]", label)}
        </div>
      ) : variant === "compact" ? (
        trigger(
          cx("inline-flex h-10 items-center gap-2 rounded-full bg-orange px-4 text-sm font-bold text-white shadow-md shadow-orange/25", className),
          <>
            <Download className="w-4 h-4" /> {label}
          </>,
        )
      ) : variant === "icon" ? (
        trigger(
          cx("flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-orange text-white shadow-md shadow-orange/25 active:scale-95", className),
          <Download className="w-5 h-5" />,
          label,
        )
      ) : (
        trigger(
          cx("flex w-full items-center gap-3 rounded-2xl bg-orange/15 px-3 py-2.5 text-sm font-bold text-[#B25E0B] transition hover:bg-orange/25", className),
          <>
            <Download className="w-4 h-4" />
            <span className="flex-1 text-left">{label}</span>
          </>,
        )
      )}

      <Modal open={help} onClose={() => setHelp(false)} title={android ? t("androidTitle") : t("title")} closeLabel={t("close")}>
        {android ? (
          <>
            <ol className="space-y-4 text-sm">
              <Step n={1}>{t("android1", { file: ANDROID_APP.fileName })}</Step>
              <Step n={2}>{t("android2")}</Step>
              <Step n={3}>{t("android3")}</Step>
            </ol>
            <a
              href={ANDROID_APP.url}
              download={ANDROID_APP.fileName}
              className="mt-5 flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-green/30 text-sm font-bold text-green hover:bg-green/5"
            >
              <Download className="w-4 h-4" /> {t("androidAgain", { size })}
            </a>
            <p className="mt-4 text-xs text-charcoal/55">{t("androidBrowserHint")}</p>
            <p className="mt-2 text-xs text-charcoal/55">{t("androidMeta", { version: ANDROID_APP.version, min: ANDROID_APP.minAndroid })}</p>
            {canPrompt && (
              <button
                type="button"
                onClick={async () => {
                  setHelp(false);
                  await promptInstall();
                }}
                className="mt-3 text-xs font-semibold text-green underline"
              >
                {t("androidNoFile")}
              </button>
            )}
          </>
        ) : platform === "ios" ? (
          <>
            <ol className="space-y-4 text-sm">
              <Step n={<Share className="w-4 h-4" />}>{t("ios1")}</Step>
              <Step n={<SquarePlus className="w-4 h-4" />}>{t("ios2")}</Step>
            </ol>
            <p className="mt-5 text-xs text-charcoal/55">{t("iosNote")}</p>
          </>
        ) : (
          <>
            <p className="flex items-center gap-2 text-sm font-bold">
              <Monitor className="w-4 h-4 text-green" /> {t("desktopHeading")}
            </p>
            <ol className="mt-3 space-y-4 text-sm">
              <Step n={1}>{t("other1")}</Step>
              <Step n={2}>{t("other2")}</Step>
            </ol>
            <p className="mt-6 flex items-center gap-2 text-sm font-bold">
              <Smartphone className="w-4 h-4 text-green" /> {t("desktopPhoneHeading")}
            </p>
            <p className="mt-2 text-sm text-charcoal/70">{t("desktopPhoneHint")}</p>
            {/* Plain link: next/link would try to open the file as a page. */}
            <a
              href={ANDROID_APP.url}
              download={ANDROID_APP.fileName}
              className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-green/30 text-sm font-bold text-green hover:bg-green/5"
            >
              <Download className="w-4 h-4" /> {t("desktopApk", { size })}
            </a>
          </>
        )}
      </Modal>
    </>
  );
}

/** One-time dismissible banner on phones. */
export function InstallBanner() {
  const t = useTranslations("install");
  const { available } = useInstallApp();
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    try {
      setHidden(localStorage.getItem("gobert:install-dismissed") === "1");
    } catch {
      setHidden(false);
    }
  }, []);
  if (!available || hidden) return null;
  const dismiss = () => {
    setHidden(true);
    try {
      localStorage.setItem("gobert:install-dismissed", "1");
    } catch {
      // ignore
    }
  };
  return (
    <div className="lg:hidden fixed inset-x-3 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-40 animate-slide-in-bottom">
      <div className="relative">
        <InstallAppButton variant="card" className="shadow-2xl" />
        <button onClick={dismiss} aria-label={t("close")} className="absolute -right-1.5 -top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-white text-charcoal shadow">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
