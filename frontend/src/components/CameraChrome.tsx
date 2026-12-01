// The chrome every Weddly Camera page shares: the wordmark at the top and the
// maker's mark + legal links at the bottom. Nothing else from the main site
// (no nav, no sign-in, no "who are you" band), so a visitor on /camera or
// /camera/start only ever meets the camera.
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ANALOG_PREVIEW_FILTER } from "../lib/analog";
import { useT } from "../lib/i18n";
import { WeddlyDove } from "./WeddlyDove";
import { Wordmark } from "./Wordmark";

/** Wordmark bar. `overlay` lays it over a photo at the top of the page; the
 *  default sits in the normal flow above a form. */
export function CameraHeader({ overlay = false }: { overlay?: boolean }) {
  return (
    <header
      className={`${
        overlay ? "absolute inset-x-0 top-0 z-20" : "relative"
      } flex items-center justify-center px-4 py-5 sm:px-6 lg:px-8`}
    >
      <Link to="/camera" aria-label="Weddly Camera" className="text-paper-50">
        <Wordmark size="sm" className="text-paper-50" />
      </Link>
    </header>
  );
}

/** Maker's mark sitting on the top rule, then the legal pages. */
export function CameraFooter() {
  const { t } = useT();
  return (
    <footer className="relative flex flex-col items-center gap-5 border-t border-paper-50/10 px-4 py-8 text-xs text-paper-500">
      {/* The mark sits ON the rule: its own dark ground masks the line behind it. */}
      <a
        href="https://tryweddly.com"
        target="_blank"
        rel="noopener noreferrer"
        className="group absolute left-1/2 top-0 inline-flex min-h-11 -translate-x-1/2 -translate-y-[120%] touch-manipulation items-center gap-2 rounded-full bg-umber-950 px-4 text-[0.7rem] font-semibold uppercase tracking-[0.22em] text-paper-300 transition-[transform,color] duration-150 ease-out [-webkit-tap-highlight-color:transparent] hover:text-paper-50 active:scale-[0.97]"
      >
        <WeddlyDove className="h-5 w-5 text-paper-300 transition-colors duration-150 group-hover:text-paper-50" />
        <span>By Wēddly</span>
      </a>
      <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
        <Link to="/terms" className="underline-offset-4 hover:text-paper-200 hover:underline">
          {t("landing.footer_legal_terms")}
        </Link>
        <Link to="/privacy" className="underline-offset-4 hover:text-paper-200 hover:underline">
          {t("landing.footer_legal_privacy")}
        </Link>
        <Link to="/imprint" className="underline-offset-4 hover:text-paper-200 hover:underline">
          {t("landing.footer_legal_imprint")}
        </Link>
      </div>
    </footer>
  );
}

/** A full camera page: forced-dark ground with the same film photo the camera
 *  landing opens on, dimmed so the copy and fields stay readable. */
export function CameraFrame({ children, lang }: { children: ReactNode; lang: string }) {
  return (
    <div
      className="dark isolate relative flex min-h-dvh flex-col overflow-x-clip bg-umber-950 font-grotesk text-paper-100"
      lang={lang}
    >
      <img
        src="/demo/hero-day.jpg"
        alt=""
        aria-hidden="true"
        className="absolute inset-0 -z-20 h-full w-full object-cover"
        style={{ filter: ANALOG_PREVIEW_FILTER, objectPosition: "50% 40%" }}
      />
      <div className="absolute inset-0 -z-10 bg-gradient-to-b from-black/60 via-umber-950/80 to-umber-950" />
      {children}
    </div>
  );
}
