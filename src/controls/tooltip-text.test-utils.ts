export function tooltipText(text: string) {
  return (_: string, element: Element | null) =>
    element?.getAttribute("data-tooltip") === text;
}
