import { useCallback, useEffect, useRef, useState } from "react";
import { idbGet, idbPut } from "./db";
import type { Chat } from "../app/AppPage";

export function useChatStore(key: string) {
  const [chats, setState] = useState<Chat[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const current = useRef<Chat[]>([]);

  useEffect(() => {
    let alive = true;
    setLoaded(false);
    void (async () => {
      let saved = await idbGet<Chat[]>(key);
      if (!saved) {
        // Migrate chats written before the IndexedDB implementation.
        let old: string | null = null;
        try { old = localStorage.getItem(key); } catch { /* storage blocked */ }
        if (old) {
          try {
            const parsed = JSON.parse(old) as Chat[];
            if (Array.isArray(parsed)) {
              await idbPut(key, parsed);
              try { localStorage.removeItem(key); } catch { /* ignore */ }
              saved = parsed;
            }
          } catch { /* leave legacy data intact on failure */ }
        }
      }
      if (!alive) return;
      current.current = Array.isArray(saved) ? saved : [];
      setState(current.current);
      setLoaded(true);
    })();
    return () => { alive = false; };
  }, [key]);

  const setChats = useCallback((next: Chat[] | ((before: Chat[]) => Chat[])) => {
    const updated = typeof next === "function" ? next(current.current) : next;
    current.current = updated;
    setState(updated);
    void idbPut(key, updated).then(() => setError(""), () => setError("Could not save chats. Check available browser storage."));
  }, [key]);

  const clearError = useCallback(() => setError(""), []);

  return { chats, setChats, loaded, error, clearError, current };
}
