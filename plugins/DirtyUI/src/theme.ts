import { hub, React } from "./runtime";

/** The suite theme, followed while it changes. */
export function useTheme() {
  const [theme, setTheme] = React.useState(hub.theme.currentKey);
  React.useEffect(() => {
    setTheme(hub.theme.currentKey);
    return hub.theme.subscribe(setTheme);
  }, []);
  return theme;
}
