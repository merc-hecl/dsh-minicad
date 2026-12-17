import { useEffect, useMemo, useState } from "react";

const preferenceKey = "minicad.toolbar.shortcut";
const recentKey = "minicad.toolbar.recent";

function recentTools() {
  return localStorage.getItem(recentKey)?.split(",") ?? [];
}

function frequentTool() {
  const counts = new Map();
  for (const id of recentTools()) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

export function useToolbarShortcut(projectId, panel) {
  const [mode, setMode] = useState(() => localStorage.getItem(preferenceKey) ?? "off");
  const shortcut = useMemo(() => mode === "auto" ? frequentTool() : mode, [mode, projectId]);
  function choose(value) {
    if (value !== "auto") localStorage.removeItem(recentKey);
    localStorage.setItem(preferenceKey, value);
    setMode(value);
  }
  useEffect(() => {
    if (mode !== "auto" || !["objects", "fit", "features", "history"].includes(panel)) return;
    localStorage.setItem(recentKey, [panel, ...recentTools()].slice(0, 24).join(","));
  }, [panel, mode]);
  return { mode, shortcut, choose };
}
