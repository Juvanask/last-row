"use client";

import { useEffect, useState, type ReactNode } from "react";
import "./controller.css";

export function ControllerTheme({ children }: { children: ReactNode }) {
  const [light, setLight] = useState(false);
  useEffect(() => {
    try {
      const preference = localStorage.getItem("last-row:controller-theme");
      setLight(preference === "light" || (preference === null && matchMedia("(prefers-color-scheme: light)").matches));
    } catch {
      // The in-memory switch works without storage.
    }
  }, []);

  return (
    <div className="controller-theme" data-theme={light ? "light" : "dark"}>
      <div className="controller-theme-toolbar mx-auto flex max-w-lg justify-end px-4 pt-[max(.5rem,env(safe-area-inset-top))] sm:px-6">
        <button className="controller-switch" type="button" aria-pressed={light} aria-label="Light theme"
          onClick={() => {
            setLight(!light);
            try {
              localStorage.setItem("last-row:controller-theme", light ? "dark" : "light");
            } catch {
              // The in-memory switch works without storage.
            }
          }}>
          {light ? "☀ Light" : "☾ Dark"}
        </button>
      </div>
      {children}
    </div>
  );
}
