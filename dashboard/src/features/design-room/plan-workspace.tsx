import { useState, type ReactNode } from "react";
import { FileText } from "lucide-react";
export function PlanWorkspace({
  children,
}: {
  children: (target: HTMLElement | null) => ReactNode;
}) {
  const [toolbarTarget, setToolbarTarget] = useState<HTMLElement | null>(null);
  return (
    <>
      <div className="plan-command-bar">
        <span className="plan-page-title">
          <FileText />
          Design plan
        </span>
        <div
          role="group"
          className="plan-toolbar"
          aria-label="Report actions"
          ref={setToolbarTarget}
        />
      </div>
      <div
        className="plan-document-pane"
        role="region"
        aria-label="Document pages"
        tabIndex={0}
      >
        {children(toolbarTarget)}
      </div>
    </>
  );
}
