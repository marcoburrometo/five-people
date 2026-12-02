(() => {
  let themePreference;
  try {
    const theme = localStorage.getItem('five-people-theme');
    if (theme === 'light' || theme === 'dark') themePreference = theme;
  } catch (error) {
    console.warn('Theme preference unavailable:', error);
  }
  if (themePreference)
    document.documentElement.dataset.themePreference = themePreference;
  document.documentElement.dataset.theme =
    themePreference ||
    (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
})();
