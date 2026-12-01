import { ref } from "vue";
import { useThemeReveal } from "./themeReveal";

const storedDark = localStorage.getItem("dark");
const dark = ref(
  storedDark === "true" ||
    (storedDark !== "false" &&
      matchMedia("(prefers-color-scheme: dark)").matches),
);
const theme = ref(
  localStorage.getItem("theme") === "letter" ? "letter" : "phase",
);
let targetDark = dark.value;

export function useAppearance() {
  const shell = ref<HTMLElement>();
  const reveal = useThemeReveal();
  function appearance(event: MouseEvent) {
    const next = !targetDark;
    targetDark = next;
    reveal(
      shell.value!,
      event.currentTarget as HTMLElement,
      [theme.value, next ? "dark" : ""],
      () => {
        dark.value = next;
        localStorage.setItem("dark", String(next));
      },
    );
  }
  function setTheme(next: string, button: HTMLElement) {
    if (next === theme.value) return;
    reveal(shell.value!, button, [next, targetDark ? "dark" : ""], () => {
      theme.value = next;
      localStorage.setItem("theme", next);
    });
  }
  return { shell, dark, theme, appearance, setTheme };
}
