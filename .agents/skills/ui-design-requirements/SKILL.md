---
name: ui-design-requirements
description: Use alongside frontend-design when designing, implementing or reviewing Harbormaster dashboard UI. Apply the project's shadcn/ui defaults, trim redundant headings and copy, and choose accessible icon buttons for familiar actions.
---

# UI design requirments

Use `$frontend-design` for layout and visual hierarchy. Apply these project defaults to the dashboard surfaces you touch.

## Start with shadcn/ui

- Check `dashboard/src/components/ui/` and `dashboard/src/shared/` first. Use the local shadcn components for every standard control. Reach for `Input`, `Textarea`, `NativeSelect` and `Button` for forms, and reuse the existing menus, dialogs, sheets and tables.
- Compose the existing variants and sizes. Follow `dashboard/components.json` and the theme tokens in `dashboard/src/styles.css`. If a primitive is missing, add the matching shadcn component to the shared UI directory. Reserve custom controls for interactions the shared components cannot support.

## Cut repeated text

- Keep one descriptive page title. Omit subtitles, introductory paragraphs and panel headings that repeat the page, tab or action. Use spacing and alignment to group related controls. Keep a subheading only when it helps people distinguish sections.
- Put the control where the action happens. A workspace name with an edit icon needs no “Workspace settings” heading or “Click here to rename” sentence.
- Keep field labels, validation, recovery steps and consequences that affect a decision. A placeholder alone cannot label a field. Preserve semantic headings and dialog titles with `sr-only` when the visible context already supplies the name.

## Choose the shortest clear action

- Prefer a familiar `lucide-react` icon alone for local actions such as copy, edit, refresh or close. Use `TooltipButton` from `@/shared/tooltip-button` with an icon size and a specific `aria-label`. It uses that label for the tooltip. Name the target when actions repeat across rows.
- Keep a short visible verb or verb and object for primary, ambiguous or consequential actions such as **Build**, **Approve revision** and **Discard changes**. A plus sign alone cannot distinguish adding an agent from creating a workspace.
- Keep controls keyboard accessible with visible focus and comfortable touch targets. Expose toggle state with `aria-pressed` and disclosure state with `aria-expanded`. Essential meaning must be clear without hover.

```tsx
<TooltipButton
  variant="ghost"
  size="icon"
  aria-label={`Rename workspace ${space.name}`}
  onClick={openRename}
>
  <Pencil aria-hidden="true" />
</TooltipButton>
```

## Check the result

Review the changed view at desktop and phone widths. Remove any text that repeats what the controls already convey. Check icon actions by keyboard and by accessible name in the relevant Playwright spec. Use `dashboard/tests/ui-consistency.spec.ts` for shared heading, theme and responsive layout checks.
