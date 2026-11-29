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
