import type { ReactElement, ReactNode } from "react";
import { useDisplay } from "../display";
import { PAGE_ICONS, PAGES } from "../pageIcons";
import { React, ui } from "../runtime";
import { useTheme } from "../theme";

/** The pages of the menu and the two buttons beside it that lead to a page. */
const ICONS = { ...PAGES, "/stats": "stats", "/settings": "settings" } as const;
type IconName = (typeof ICONS)[keyof typeof ICONS];

interface MenuPart {
  className?: string;
  children?: ReactNode;
  /** Where an entry of the menu and a button beside it lead. */
  eventKey?: string;
  to?: string;
  /** Only an icon has these. */
  icon?: unknown;
  spin?: boolean;
}

/** A page's icon in the suite's theme, or Stash's own one. */
function PageIcon({ page, own }: { page: IconName; own: ReactElement<MenuPart> }) {
  const theme = useTheme();
  const { menuIcons, pageColors } = useDisplay();
  const icons = PAGE_ICONS[theme];
  // On a bar that another theme plugin colours, these would not fit.
  if (!icons || menuIcons !== "theme" || pageColors !== "theme") return own;
  if (page === "stats") return <ui.NavIcon name="stats" />;
  const { className, spin } = own.props;
  if (page === "settings")
    return (
      <i aria-hidden="true" className={"dirty-ui-nav-icon" + (spin ? " dui-turning" : "")}>
        {icons.settings(!!spin)}
      </i>
    );
  // Stash's own classes give it the size and place of the icon it stands for.
  return React.cloneElement(icons[page](), {
    "aria-hidden": true,
    className: "fa-icon dui-page-icon " + className,
  });
}

/** Stash's settings button is a component of its own, which knows whether a task runs: its result is what changes. */
function OwnPart({ page, own }: { page: IconName; own: ReactElement }) {
  const draw = own.type as (props: unknown) => ReactNode;
  return <React.Fragment>{withPageIcons(draw(own.props), page)}</React.Fragment>;
}

/** Stash's menu with the icons of its pages exchanged; everything else, other plugins' entries too, stays as it is. */
export function withPageIcons(node: ReactNode, page?: IconName): ReactNode {
  if (Array.isArray(node)) return node.map(child => withPageIcons(child, page));
  if (!React.isValidElement<MenuPart>(node)) return node;
  const { children, eventKey, icon, to } = node.props;
  const inside = page || ICONS[(eventKey || to) as keyof typeof ICONS];
  if (inside && icon) return <PageIcon page={inside} own={node} />;
  if (inside && typeof node.type === "function" && !node.type.prototype?.isReactComponent && !children)
    return <OwnPart page={inside} own={node} />;
  if (!inside && node.type !== React.Fragment) return node;
  return React.cloneElement(node, { children: withPageIcons(children, inside) });
}
