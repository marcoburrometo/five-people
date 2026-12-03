export function followHistory(
  list: HTMLOListElement,
  returnToLive: HTMLButtonElement,
) {
  let following = true;
  list.addEventListener('scroll', () => {
    following = list.scrollHeight - list.scrollTop - list.clientHeight < 24;
    returnToLive.hidden = following;
  });
  returnToLive.addEventListener('click', () => {
    following = true;
    list.scrollTop = list.scrollHeight;
    returnToLive.hidden = true;
    list.focus({ preventScroll: true });
  });
  const observer = new ResizeObserver(() => {
    if (following) list.scrollTop = list.scrollHeight;
  });
  observer.observe(list);

  return {
    reset() {
      following = true;
      returnToLive.hidden = true;
    },
    append(fragment: DocumentFragment) {
      list.append(fragment);
      if (following) list.scrollTop = list.scrollHeight;
    },
  };
}
