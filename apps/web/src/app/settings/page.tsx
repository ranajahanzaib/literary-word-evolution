import type { Metadata } from "next";
import SettingsPanel from "./SettingsPanel";

export const metadata: Metadata = {
  title: "Settings — Lexicon Atlas",
  description: "Set theme and motion preferences for Lexicon Atlas.",
};

export default function SettingsPage() {
  return <SettingsPanel />;
}
