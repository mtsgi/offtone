import { nextTick } from "vue";

export async function navigate(root: ParentNode, label: string) {
  const link = [
    ...root.querySelectorAll<HTMLElement>(
      'nav[aria-label="メインナビゲーション"] [data-slot="link"]',
    ),
  ].find((item) => item.textContent?.trim() === label);
  if (!link) throw new Error(`Missing navigation item: ${label}`);
  link.click();
  await nextTick();
}

export function tab(root: ParentNode, label: string) {
  const result = [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (item) => item.textContent?.trim() === label,
  );
  if (!result) throw new Error(`Missing library tab: ${label}`);
  return result;
}

export function openPanel(root: ParentNode): HTMLElement {
  const panel = root.querySelector<HTMLElement>('[role="dialog"][data-state="open"]');
  if (!panel) throw new Error("Missing open dialog");
  return panel;
}

export function closePanel(panel: ParentNode) {
  panel.querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')!.click();
}
