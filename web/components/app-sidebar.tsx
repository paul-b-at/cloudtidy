import { EyeIcon, FileQuestionIcon, FilesIcon, FolderIcon, GaugeIcon, HistoryIcon, InboxIcon } from 'lucide-react';
import { useMemo } from 'react';
import { Badge } from '@/components/ui/badge';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarRail,
  useSidebar,
} from '@/components/ui/sidebar';
import { groups, tree } from '@/lib/rows';
import type { State, Store, View } from '@/lib/store';

const VIEWS: [View, string, typeof EyeIcon][] = [
  ['preview', 'Preview', EyeIcon],
  ['history', 'History', HistoryIcon],
  ['model', 'Model', GaugeIcon],
];
const icon = (id: string) => (id === 'inbox' ? InboxIcon : id === 'review' ? FileQuestionIcon : FolderIcon);

export function AppSidebar({
  store,
  state,
  where,
  choose,
}: {
  store: Store;
  state: State;
  where: string;
  choose: (id: string) => void;
}) {
  const { setOpenMobile } = useSidebar(),
    { info } = store,
    folders = useMemo(() => tree(groups(state.rows, info)), [state.rows, info]),
    here = state.view === 'preview',
    go = (id: string) => {
      choose(id);
      setOpenMobile(false);
    };
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" render={<div />} className="hover:bg-transparent active:bg-transparent">
              <span className="flex aspect-square size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                <FolderIcon className="size-4" />
              </span>
              <span className="grid flex-1 text-left leading-tight">
                <span className="truncate font-medium">cloudtidy</span>
                <span className="truncate text-xs text-muted-foreground">Version {info.version}</span>
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {VIEWS.map(([view, label, Icon]) => (
                <SidebarMenuItem key={view}>
                  <SidebarMenuButton
                    isActive={state.view === view}
                    aria-current={state.view === view ? 'page' : undefined}
                    tooltip={label}
                    onClick={() => {
                      void store.show(view);
                      setOpenMobile(false);
                    }}
                  >
                    <Icon />
                    <span>{label}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        {folders.length > 0 && (
          <SidebarGroup className="group-data-[collapsible=icon]:hidden">
            <SidebarGroupLabel>Where the files go</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton isActive={here && !where} aria-pressed={here && !where} onClick={() => go('')}>
                    <FilesIcon />
                    <span>All files</span>
                  </SidebarMenuButton>
                  <SidebarMenuBadge>{state.rows.length}</SidebarMenuBadge>
                </SidebarMenuItem>
                {folders.map(f => {
                  const Icon = icon(f.id);
                  return (
                    <SidebarMenuItem key={f.id}>
                      <SidebarMenuButton
                        isActive={here && where === f.id}
                        aria-pressed={here && where === f.id}
                        onClick={() => go(f.id)}
                      >
                        <Icon />
                        <span className="pr-6">{f.name}</span>
                      </SidebarMenuButton>
                      <SidebarMenuBadge>{f.files}</SidebarMenuBadge>
                      {f.inside.length > 0 && (
                        <SidebarMenuSub className="mr-0 pr-0">
                          {f.inside.map(s => (
                            <SidebarMenuSubItem key={s.id}>
                              <SidebarMenuSubButton
                                render={<button type="button" />}
                                isActive={here && where === s.id}
                                aria-pressed={here && where === s.id}
                                onClick={() => go(s.id)}
                                className="w-full"
                              >
                                <span className="flex-1 text-left">{s.name}</span>
                                <span className="text-xs tabular-nums">{s.files}</span>
                              </SidebarMenuSubButton>
                            </SidebarMenuSubItem>
                          ))}
                        </SidebarMenuSub>
                      )}
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>
      {info.demo && (
        <SidebarFooter className="group-data-[collapsible=icon]:hidden">
          <Badge variant="outline">Practice folder</Badge>
        </SidebarFooter>
      )}
      <SidebarRail />
    </Sidebar>
  );
}
