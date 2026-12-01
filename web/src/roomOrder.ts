import Sortable from "sortablejs";
import type { ObjectDirective } from "vue";

type Move = (from: number, to: number) => void;

export const vRoomOrder: ObjectDirective<HTMLElement, Move> = {
  mounted(list, { value: move }) {
    Sortable.create(list, {
      handle: ".sort-grip, .card.sortable",
      draggable: ".room-tile",
      animation: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? 0
        : 150,
      ghostClass: "sort-placeholder",
      chosenClass: "sort-chosen",
      fallbackTolerance: 4,
      delay: 140,
      delayOnTouchOnly: true,
      onUpdate({ item, oldIndex, newIndex }) {
        if (oldIndex === undefined || newIndex === undefined) return;
        // Vue owns the keyed children. Restore the DOM before updating the list.
        item.remove();
        list.insertBefore(item, list.children[oldIndex] ?? null);
        move(oldIndex, newIndex);
      },
    });
  },
  beforeUnmount(list) {
    Sortable.get(list)?.destroy();
  },
};

export function restoreRoomOrder<T extends { invite: string }>(
  rows: T[],
  key: string,
) {
  try {
    const order: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(order) || !order.length) return rows;
    const index = new Map(order.map((id, i) => [id, i]));
    return rows.sort(
      (a, b) =>
        (index.get(a.invite) ?? order.length) -
        (index.get(b.invite) ?? order.length),
    );
  } catch {
    return rows;
  }
}
