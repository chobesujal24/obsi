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
        const old = localStorage.getItem(key);
        if (old) {
          try {
            const parsed = JSON.parse(old) as Chat[];
            if (Array.isArray(parsed)) {
              await idbPut(key, parsed);
              localStorage.removeItem(key);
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

  return { chats, setChats, loaded, error, current };
}