import { nextTick, onBeforeUnmount } from "vue";

// Keep the color change and its visible transition together, including on WebViews
// without same-document View Transitions.
export function useThemeReveal() {
  let finish: (() => void) | undefined;
  onBeforeUnmount(() => finish?.());

  return function reveal(
    shell: HTMLElement,
    control: HTMLElement,
    nextPalette: string[],
    apply: () => void,
  ) {
    finish?.();
    if (
      matchMedia("(prefers-reduced-motion: reduce)").matches ||
      (!document.startViewTransition && !shell.animate)
    ) {
      apply();
      return;
    }

    const rect = control.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const radius = Math.ceil(
      Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)),
    );
    const origin = `at ${x}px ${y}px`;
    const from = `circle(0px ${origin})`;
    const to = `circle(${radius}px ${origin})`;
    let applied = false;
    function update() {
      if (!applied) {
        applied = true;
        apply();
      }
    }

    if (document.startViewTransition) {
      const root = document.documentElement;
      root.classList.add("theme-reveal");
      root.style.setProperty("--theme-reveal-from", from);
      root.style.setProperty("--theme-reveal-to", to);
      const transition = document.startViewTransition(async () => {
        update();
        await nextTick();
      });
      const clean = () => {
        if (finish !== stop) return;
        root.classList.remove("theme-reveal");
        root.style.removeProperty("--theme-reveal-from");
        root.style.removeProperty("--theme-reveal-to");
        finish = undefined;
      };
      const stop = () => {
        update();
        transition.skipTransition();
        clean();
      };
      finish = stop;
      void transition.ready.catch(() => {}); // A superseded transition can skip its first frame.
      void transition.finished.then(clean, clean);
      return;
    }

    // Copy only the shell's scoped style attribute, without duplicating its UI.
    const veil = shell.cloneNode(false) as HTMLElement;
    veil.className = ["app-shell", "theme-veil", ...nextPalette].join(" ");
    veil.setAttribute("aria-hidden", "true");
    shell.append(veil);
    const wave = veil.animate([{ clipPath: from }, { clipPath: to }], {
      duration: 360,
      easing: "cubic-bezier(.22,.66,.25,1)",
      fill: "both",
    });
    const stop = () => {
      update();
      veil.remove();
      if (finish === stop) finish = undefined;
    };
    finish = stop;
    void wave.finished
      .then(async () => {
        if (finish !== stop) return;
        update();
        await nextTick();
        if (finish === stop)
          await veil.animate([{ opacity: 1 }, { opacity: 0 }], 150).finished;
      })
      .finally(stop)
      .catch(() => {});
  };
}
