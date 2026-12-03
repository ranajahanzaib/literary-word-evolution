"use client";

import { ArrowLeft, Check, Moon, Sun } from "lucide-react";
import Link from "next/link";
import { useSyncExternalStore } from "react";
import {
  getReducedMotionSnapshot,
  getServerReducedMotionSnapshot,
  getServerThemeSnapshot,
  getThemeSnapshot,
  setReducedMotionPreference,
  setThemePreference,
  subscribePreferences,
} from "../preferences";

export default function SettingsPanel() {
  const theme = useSyncExternalStore(
    subscribePreferences,
    getThemeSnapshot,
    getServerThemeSnapshot,
  );
  const reducedMotion = useSyncExternalStore(
    subscribePreferences,
    getReducedMotionSnapshot,
    getServerReducedMotionSnapshot,
  );

  return (
    <main className="settings-page" id="top">
      <header className="settings-top">
        <Link href="/" className="back-link">
          <ArrowLeft size={15} /> Return to the observatory
        </Link>
        <span>
          LEXICON ATLAS <i>·</i> PREFERENCES
        </span>
      </header>
      <div className="settings-content">
        <p className="archive-eyebrow">RESEARCH DESK · PREFERENCES</p>
        <h1>
          Set the tone of your <em>workspace.</em>
        </h1>
        <p className="settings-intro">
          These preferences are stored in this browser and stay on this device.
        </p>

        <section
          className="settings-section"
          aria-labelledby="appearance-heading"
        >
          <div>
            <span className="settings-index">01 / APPEARANCE</span>
            <h2 id="appearance-heading">Color theme</h2>
            <p>
              Choose the palette used throughout the observatory. Dark mode is
              the default.
            </p>
          </div>
          <div className="theme-options" role="group" aria-label="Color theme">
            <button
              type="button"
              className={theme === "dark" ? "selected" : ""}
              aria-pressed={theme === "dark"}
              onClick={() => setThemePreference("dark")}
            >
              <Moon size={18} />
              <span>Dark</span>
              {theme === "dark" && <Check size={15} className="theme-check" />}
            </button>
            <button
              type="button"
              className={theme === "light" ? "selected" : ""}
              aria-pressed={theme === "light"}
              onClick={() => setThemePreference("light")}
            >
              <Sun size={18} />
              <span>Light</span>
              {theme === "light" && <Check size={15} className="theme-check" />}
            </button>
          </div>
        </section>

        <section className="settings-section" aria-labelledby="motion-heading">
          <div>
            <span className="settings-index">02 / ACCESSIBILITY</span>
            <h2 id="motion-heading">Reduced motion</h2>
            <p>
              Minimize decorative transitions and loading animations while
              keeping research interactions available.
            </p>
          </div>
          <label className="motion-control">
            <span>
              <strong>Reduce nonessential motion</strong>
              <small>Applies across pages in this browser</small>
            </span>
            <input
              type="checkbox"
              checked={reducedMotion}
              onChange={(event) =>
                setReducedMotionPreference(event.target.checked)
              }
            />
          </label>
        </section>
        <p className="settings-footnote">
          Preferences are saved locally. Clearing this browser’s site data will
          reset them to dark mode with standard motion.
        </p>
      </div>
    </main>
  );
}
