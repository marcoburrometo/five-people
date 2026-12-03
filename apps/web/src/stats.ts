export function formatStoryElapsed(startedAt: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  const time = [hours, minutes, remainder]
    .map((value) => String(value).padStart(2, '0'))
    .join(':');
  return days > 0 ? `${days}d ${time}` : time;
}

export function createStoryElapsedView(
  element: HTMLElement,
  now: () => number,
) {
  let startedAt: string | undefined;
  const render = () => {
    element.textContent = startedAt
      ? formatStoryElapsed(startedAt, now())
      : 'Unavailable';
  };
  return {
    render,
    setStart(value: string) {
      startedAt = value;
      render();
    },
    clear() {
      startedAt = undefined;
      render();
    },
  };
}
