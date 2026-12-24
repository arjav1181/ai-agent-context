# Tickets v2 Bot Design System

## 1. Discord Embed Themes
- **Support Panel:** Primary action hub; neutral background with accent border.
- **Open Ticket:** Informational header; clear status indication.
- **Claimed Ticket:** Highlighted staff interaction; subtle success state styling.
- **Closed/Log Transcript:** Archival state; muted color palette.
- **Mod AI Triage:** Analytical focus; distinct iconography/badge.
- **Fun AI Game Hub:** Vibrant, interactive styling; high-contrast elements.

## 2. Color Palette Tokens
| Element | Hex | Decimal |
| :--- | :--- | :--- |
| Background (Dark) | #36393f | (54, 57, 63) |
| Embed Background | #2f3136 | (47, 49, 54) |
| Text Primary | #dcddde | (220, 221, 222) |
| Accent (Discord) | #7289da | (114, 137, 218) |

## 3. Component Specifications
- **Buttons:** Rounded corners (4px), distinct hover states, clear hierarchy (Primary vs. Secondary).
- **Typography:** Sans-serif (Helvetica Neue/Arial stack).
- **Formatting:** Use Markdown-compatible structure; keep code blocks for logs.

## 4. Accessibility
- **Contrast:** Minimum 4.5:1 ratio for text.
- **Indicators:** Never use color alone for status; include icons or text labels.
- **Alt Text:** Mandatory for all embedded images.
