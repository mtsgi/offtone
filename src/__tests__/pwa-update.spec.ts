import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createPinia, disposePinia } from "pinia";
import { trackId } from "../lib/catalog";
import type { Track } from "../lib/library";
import * as historyDatabase from "../lib/play-history";
import { createPwaUpdate } from "../lib/pwa-update";
import { usePlayHistoryStore } from "../stores/play-history";
import { usePlayerStore } from "../stores/player";

function setup(beforeReload?: () => Promise<void>) {
  vi.useFakeTimers();
  const workers = new EventTarget() as ServiceWorkerContainer;
  let controller: object | null = {};
  Object.defineProperty(workers, "controller", { get: () => controller });
  const browser = new EventTarget() as Window;
  const reload = vi.fn();
  Object.defineProperty(browser, "location", { value: { reload } });
  const checkForUpdate = vi.fn().mockResolvedValue(undefined);
  const registration = {
    waiting: {},
    update: checkForUpdate,
  } as unknown as ServiceWorkerRegistration;
  let callbacks!: Parameters<Parameters<typeof createPwaUpdate>[0]>[0];
  const update = vi.fn().mockResolvedValue(undefined);
  const register = vi.fn((options: typeof callbacks) => {
    callbacks = options;
    return update;
  });
  const updater = createPwaUpdate(register, workers, browser, beforeReload);
  callbacks.onRegisteredSW("/offtone/sw.js", registration);
  function changeController() {
    controller = {};
    workers.dispatchEvent(new Event("controllerchange"));
  }
  return {
    updater,
    callbacks,
    registration,
    checkForUpdate,
    update,
    reload,
    changeController,
    browser,
    register,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("PWA updates", () => {
  it("does nothing without an update and detects a waiting version", () => {
    const { updater, callbacks, reload } = setup();
    expect(updater.state.available).toBe(false);
    callbacks.onNeedRefresh();
    expect(updater.state.available).toBe(true);
    expect(reload).not.toHaveBeenCalled();
    updater.dispose();
  });

  it("defers playback updates and allows the notice to be reopened", () => {
    const { updater, callbacks, update, reload } = setup();
    callbacks.onNeedRefresh();
    updater.requestUpdate(true);
    expect(updater.state.confirming).toBe(true);
    updater.defer();
    expect(updater.state.deferred).toBe(true);
    expect(updater.state.available).toBe(true);
    updater.show();
    expect(updater.state.deferred).toBe(false);
    expect(update).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    updater.dispose();
  });

  it("applies while stopped only after the worker takes control, ignoring duplicate requests", async () => {
    const { updater, callbacks, update, changeController, reload } = setup();
    callbacks.onNeedRefresh();
    updater.requestUpdate(false);
    updater.requestUpdate(false);
    expect(update).toHaveBeenCalledTimes(1);
    expect(updater.state.applying).toBe(true);
    expect(reload).not.toHaveBeenCalled();
    changeController();
    expect(reload).toHaveBeenCalledTimes(1);
    updater.dispose();
  });

  it("requires a second explicit action during playback", () => {
    const { updater, callbacks, update, changeController, reload } = setup();
    callbacks.onNeedRefresh();
    updater.requestUpdate(true);
    expect(update).not.toHaveBeenCalled();
    updater.requestUpdate(true);
    expect(update).not.toHaveBeenCalled();
    updater.confirmUpdate();
    expect(update).toHaveBeenCalledTimes(1);
    changeController();
    expect(reload).toHaveBeenCalledTimes(1);
    updater.dispose();
  });

  it("waits for the playback save before reloading and reloads even if saving fails", async () => {
    let rejectSave!: (error: Error) => void;
    const saving = new Promise<void>((_resolve, reject) => {
      rejectSave = reject;
    });
    const save = vi.fn(() => saving);
    const { updater, callbacks, changeController, reload } = setup(save);
    callbacks.onNeedRefresh();
    updater.requestUpdate(true);
    updater.confirmUpdate();
    expect(save).not.toHaveBeenCalled();
    changeController();
    changeController();
    expect(save).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
    rejectSave(new Error("storage unavailable"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledOnce();
    updater.dispose();
  });

  it.each([false, true])(
    "waits for qualified history up to the same save deadline: %s",
    async (stall) => {
      vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
      vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
      const pinia = createPinia();
      const history = usePlayHistoryStore(pinia);
      const player = usePlayerStore(pinia);
      const rootId = "root-id";
      vi.spyOn(historyDatabase, "beginPlayAttempt").mockResolvedValue({ rootId, sequence: 1 });
      let finish!: (recorded: boolean) => void;
      const record = vi
        .spyOn(historyDatabase, "recordPlay")
        .mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const { updater, callbacks, changeController, reload } = setup(player.flushPlayback);
      const path = "a.mp3";
      const qualify = history.beginAttempt(rootId, { id: trackId(rootId, path), path } as Track)!;
      qualify();
      callbacks.onNeedRefresh();
      updater.requestUpdate(false);
      changeController();

      await vi.advanceTimersByTimeAsync(1999);
      expect(record).toHaveBeenCalledOnce();
      expect(reload).not.toHaveBeenCalled();
      if (stall) {
        await vi.advanceTimersByTimeAsync(1);
        expect(reload).toHaveBeenCalledOnce();
      }
      finish(true);
      await history.flush();
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).toHaveBeenCalledOnce();
      updater.dispose();
      disposePinia(pinia);
    },
  );

  it.each([false, true])(
    "reloads after the save deadline when the worker was already activated: %s",
    async (alreadyActivated) => {
      let rejectSave!: (error: Error) => void;
      const saving = new Promise<void>((_resolve, reject) => {
        rejectSave = reject;
      });
      const save = vi.fn(() => saving);
      const { updater, callbacks, registration, changeController, reload } = setup(save);
      callbacks.onNeedRefresh();
      if (alreadyActivated) {
        Object.defineProperty(registration, "waiting", { value: null });
        changeController();
        expect(save).not.toHaveBeenCalled();
      }
      updater.requestUpdate(false);
      if (!alreadyActivated) changeController();

      expect(save).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1999);
      expect(reload).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(reload).toHaveBeenCalledOnce();
      expect(updater.state.error).toBe("");

      rejectSave(new Error("storage failed after the deadline"));
      await vi.advanceTimersByTimeAsync(15000);
      expect(reload).toHaveBeenCalledOnce();
      expect(updater.state.error).toBe("");
      updater.dispose();
    },
  );

  it("reports a failed or stalled activation and permits retry", async () => {
    const { updater, callbacks, update } = setup();
    callbacks.onNeedRefresh();
    update.mockRejectedValueOnce(new Error("failed"));
    updater.requestUpdate(false);
    await Promise.resolve();
    expect(updater.state.error).toContain("適用できませんでした");
    expect(updater.state.applying).toBe(false);
    updater.requestUpdate(false);
    vi.advanceTimersByTime(15000);
    expect(updater.state.error).toContain("適用できませんでした");
    expect(updater.state.applying).toBe(false);
    updater.dispose();
  });

  it("clears a stale notice if no worker is waiting", () => {
    const { updater, callbacks, registration, update } = setup();
    callbacks.onNeedRefresh();
    Object.defineProperty(registration, "waiting", { value: null });
    updater.requestUpdate(false);
    expect(updater.state.available).toBe(false);
    expect(updater.state.error).toContain("待機していません");
    expect(update).not.toHaveBeenCalled();
    updater.dispose();
  });

  it("does not reload when another tab activates the update", () => {
    const { updater, callbacks, changeController, reload, update, registration } = setup();
    callbacks.onNeedRefresh();
    updater.defer();
    Object.defineProperty(registration, "waiting", { value: null });
    changeController();
    callbacks.onNeedReload();
    expect(reload).not.toHaveBeenCalled();
    updater.show();
    updater.requestUpdate(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
    updater.dispose();
  });

  it("checks for updates on return online and reports failures", async () => {
    const { updater, browser, checkForUpdate } = setup();
    checkForUpdate.mockRejectedValueOnce(new Error("offline"));
    browser.dispatchEvent(new Event("online"));
    await Promise.resolve();
    expect(checkForUpdate).toHaveBeenCalledTimes(1);
    expect(updater.state.error).toContain("確認に失敗");
    updater.dispose();
  });
});
