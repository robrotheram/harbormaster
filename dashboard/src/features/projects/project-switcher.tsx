import { Link } from "@tanstack/react-router";
import { Check, ChevronDown, FolderOpen, Folders, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarTooltip } from "@/components/ui/tooltip";
import type { Project, Section } from "@/shared/types";

export function ProjectSwitcher({
  current,
  projects,
  section,
  collapsed,
  onNavigate,
  onCreate,
}: {
  current: Project;
  projects: Project[];
  section: Section;
  collapsed: boolean;
  onNavigate: () => void;
  onCreate: () => void;
}) {
  const label = `Switch project: ${current.name}`;
  const choices = [current, ...projects.filter((p) => p.id !== current.id)];
  return (
    <div className="project-switcher">
      <DropdownMenu>
        <SidebarTooltip label={label} enabled={collapsed}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              className="project-switcher-button"
              aria-label={label}
            >
              <FolderOpen aria-hidden />
              <span
                className="rail-label flex-1 truncate text-left"
                title={current.name}
              >
                {current.name}
              </span>
              <ChevronDown
                aria-hidden
                className="rail-label text-muted-foreground"
              />
            </Button>
          </DropdownMenuTrigger>
        </SidebarTooltip>
        <DropdownMenuContent
          aria-label="Switch project"
          side={collapsed ? "right" : "bottom"}
          align="start"
          collisionPadding={8}
          className="flex w-68 max-w-[calc(100vw-1rem)] flex-col"
        >
          <div className="min-h-11 max-h-64 overflow-y-auto">
            {choices.map((project) => {
              const active = project.id === current.id;
              return (
                <DropdownMenuItem
                  key={project.id}
                  textValue={project.name}
                  asChild
                  className="min-h-10 px-3 text-[13px] aria-current:bg-muted aria-current:font-medium max-lg:min-h-11"
                >
                  <Link
                    to="/projects/$projectId/$section"
                    params={{ projectId: project.id, section }}
                    aria-current={active ? "true" : undefined}
                    onClick={onNavigate}
                  >
                    <span className="flex-1 wrap-anywhere">{project.name}</span>
                    {active && <Check aria-hidden />}
                  </Link>
                </DropdownMenuItem>
              );
            })}
          </div>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            asChild
            className="min-h-9 gap-3.5 px-3 text-[13px] max-lg:min-h-11"
          >
            <Link to="/projects" onClick={onNavigate}>
              <Folders aria-hidden /> All projects
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem
            className="min-h-9 gap-3.5 px-3 text-[13px] max-lg:min-h-11"
            onSelect={() => {
              onNavigate();
              onCreate();
            }}
          >
            <Plus aria-hidden /> New project
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
