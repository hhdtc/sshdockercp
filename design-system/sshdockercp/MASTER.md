# sshdockercp UI design system

## Skill and verified guidance

Project skill: `.agents/skills/ui-ux-pro-max/SKILL.md`, installed from https://github.com/nextlevelbuilder/ui-ux-pro-max-skill. The upstream revision is recorded in `UPSTREAM_COMMIT`; its MIT license is included.

The design-system generator identified **Developer Tool / IDE**, **Dark Mode (OLED)**, and **Developer Mono**. The generic landing-page pattern was unsuitable for this application and is not applied. Targeted searches verified:

- Product: Developer Tool / IDE → Dark Mode + Minimalism & Swiss Style, real-time monitor/terminal workspace, clear focus states.
- Style: Minimalism & Swiss Style → clear hierarchy, geometric grids, minimal effects, contrast and responsive layout.
- Typography: Developer Mono → IBM Plex Sans for UI, JetBrains Mono for code/technical data. Font files and OFL licenses are self-hosted under `public/fonts`.
- UX: Navigation / Active State → visible current selection. Deep Linking → URL hash for the current workspace tab, without putting host details or credentials in URLs.

## Application layout (project-specific decisions)

- Permanent left host sidebar on desktop: search, saved host list, explicit connection status, add-host action, security footer.
- Host workspace: current host name and endpoint, connection state, then Deploy files / Host files / Connections navigation.
- Main deployment column: destination, source selection, exact target preview and review action. Supporting column: container overview, backup route and maintenance reminder.
- Host changes clear selected uploads, container, SFTP listing and release history before loading the new host. Destructive requests carry the expected host ID and are rejected if another tab changed the connection.
- No fabricated hosts, container counts, health, or timestamps. Saved profiles are not labeled online unless an SSH connection is active.
- Narrow screens stack the host picker above the workspace. All navigation remains available; forms and tables must not force horizontal page scrolling.

## Tokens and interaction

- Existing `--bg`, `--surface`, `--ink`, `--muted`, `--line`, `--accent`, `--nav`, and `--danger` semantic tokens remain the theme foundation.
- Base palette from verified developer-tool recommendation: background `#0F172A`, card `#1B2336`, text `#F8FAFC`, muted `#94A3B8`, success/accent `#22C55E`. Supporting blue focus and amber caution roles distinguish information from destructive confirmation.
- 4/8px spacing rhythm; restrained 8–12px radii, 1px borders, minimal shadows. No gradients, decorative blur, or marketing hero.
- Body 16px, compact data labels 12–14px, functional section headings 18–24px. Long names wrap without displacing connection controls.
- One SVG outline icon language; decorative icons hidden from assistive technology. Native forms and buttons, visible labels and keyboard focus.
- Hover transitions 160–200ms; no layout motion, and reduced-motion support.
- Review target widths 375, 768, 1024 and 1440px. Normal text at least 4.5:1 contrast; meaningful controls/focus at least 3:1.

## Validation

Verify locked, empty, saved-host, connecting, connected, connection-failure and Docker-unavailable states. Check host search, switching, stale-result rejection, destination recall, file selection, keyboard navigation and review-dialog cancellation. Preserve the existing encryption, fingerprint, backup and rollback tests.
