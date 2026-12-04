import { ChevronDown, Database, Fingerprint, HardDrive, History, KeyRound, Notebook as NotebookIcon, Settings, Shield, Tag, UserCircle, Users, Workflow } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { AppUser, Notebook } from "@/lib/types";
import { AccountNotebooks } from "@/features/account/AccountNotebooks";
import { AccountProfile } from "@/features/account/AccountProfile";
import { AuthorTagPanel } from "@/features/account/AuthorTagPanel";
import { PasswordPanel } from "@/features/account/PasswordPanel";
import { SigningKeysPanel } from "@/features/account/SigningKeysPanel";
import { AdminActivityPanel } from "@/features/account/admin/AdminActivityPanel";
import { AppSettingsPanel } from "@/features/account/admin/AppSettingsPanel";
import { BackupsAdminPanel } from "@/features/account/admin/BackupsAdminPanel";
import { DataAdminPanel } from "@/features/account/admin/DataAdminPanel";
import { SchemaAdminPanel } from "@/features/account/admin/SchemaAdminPanel";
import { TagsAdminPanel } from "@/features/account/admin/TagsAdminPanel";
import { UsersAdminPanel } from "@/features/account/admin/UsersAdminPanel";

type AccountTab = "profile" | "notebooks" | "security" | "app" | "users" | "activity" | "data" | "backups" | "schema" | "tags";

function SecurityDetailsCard({
  children,
  icon: Icon,
  onToggle,
  open,
  title,
}: {
  children: ReactNode;
  icon: LucideIcon;
  onToggle: (open: boolean) => void;
  open: boolean;
  title: string;
}) {
  return (
    <details
      open={open}
      onToggle={(event) => onToggle(event.currentTarget.open)}
      className="group max-w-2xl border border-slate-200 bg-white"
    >
      <summary className="flex cursor-pointer list-none items-start justify-between gap-3 p-5 hover:bg-slate-50 [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center border border-slate-200 bg-slate-50 text-slate-600">
            <Icon size={21} />
          </span>
          <span className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold text-slate-950">{title}</h2>
          </span>
        </span>
        <ChevronDown size={16} className="mt-3 shrink-0 text-slate-500 transition-transform group-open:rotate-180" />
      </summary>
      {open ? <div className="border-t border-slate-100 p-5">{children}</div> : null}
    </details>
  );
}

export function AccountView({ user, notebooks, onChanged }: { user: AppUser; notebooks: Notebook[]; onChanged: () => Promise<void> }) {
  const [activeTab, setActiveTab] = useState<AccountTab>("profile");
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [signingKeysOpen, setSigningKeysOpen] = useState(false);
  const tabs: Array<{ id: AccountTab; label: string; icon: LucideIcon; adminOnly?: boolean }> = [
    { id: "profile", label: "Profile", icon: UserCircle },
    { id: "notebooks", label: "Notebooks", icon: NotebookIcon },
    { id: "security", label: "Security", icon: KeyRound },
    ...(user.role === "admin" ? [{ id: "users" as AccountTab, label: "Users", icon: Users, adminOnly: true }] : []),
    ...(user.role === "admin" ? [{ id: "activity" as AccountTab, label: "Activity", icon: History, adminOnly: true }] : []),
    ...(user.role === "admin" ? [{ id: "data" as AccountTab, label: "Data", icon: Database, adminOnly: true }] : []),
    ...(user.role === "admin" ? [{ id: "backups" as AccountTab, label: "Backups", icon: HardDrive, adminOnly: true }] : []),
    ...(user.role === "admin" ? [{ id: "schema" as AccountTab, label: "Schema", icon: Workflow, adminOnly: true }] : []),
    ...(user.role === "admin" ? [{ id: "tags" as AccountTab, label: "Tags", icon: Tag, adminOnly: true }] : []),
    ...(user.role === "admin" ? [{ id: "app" as AccountTab, label: "App Settings", icon: Settings, adminOnly: true }] : []),
  ];

  return (
    <section className="min-h-screen overflow-y-auto scroll-contained scrollbar-hidden bg-white p-8">
      <div className={`mx-auto ${activeTab === "schema" ? "max-w-none" : "max-w-6xl"}`}>
        <div className="mb-8">
          <h1 className="text-2xl font-semibold text-slate-950">Account Settings</h1>
        </div>

        <div className="mb-6 flex flex-wrap gap-2 border-b border-slate-200">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`relative inline-flex h-10 items-center gap-2 border-b-2 px-3 pr-5 text-sm font-medium ${selected ? "border-slate-950 text-slate-950" : "border-transparent text-slate-500 hover:text-slate-900"}`}
              >
                <Icon size={16} />
                {tab.label}
                {tab.adminOnly ? (
                  <Shield
                    size={9}
                    fill="currentColor"
                    strokeWidth={0}
                    className={`pointer-events-none absolute right-2 top-2 ${selected ? "text-slate-900" : "text-slate-600"}`}
                    aria-label="Admin only"
                  />
                ) : null}
              </button>
            );
          })}
        </div>

        {activeTab === "profile" ? (
          <div className="max-w-2xl space-y-4">
            <AccountProfile user={user} onChanged={onChanged} />
            <AuthorTagPanel user={user} onChanged={onChanged} />
          </div>
        ) : null}
        {activeTab === "notebooks" ? <AccountNotebooks notebooks={notebooks} /> : null}
        {activeTab === "security" ? (
          <div className="space-y-4">
            <SecurityDetailsCard open={passwordOpen} onToggle={setPasswordOpen} icon={KeyRound} title="Change password">
              <PasswordPanel embedded />
            </SecurityDetailsCard>
            <SecurityDetailsCard open={signingKeysOpen} onToggle={setSigningKeysOpen} icon={Fingerprint} title="Signing keys">
              <SigningKeysPanel embedded />
            </SecurityDetailsCard>
          </div>
        ) : null}
        {activeTab === "app" && user.role === "admin" ? <AppSettingsPanel onChanged={onChanged} /> : null}
        {activeTab === "users" && user.role === "admin" ? <UsersAdminPanel currentUserId={user.id} /> : null}
        {activeTab === "activity" && user.role === "admin" ? <AdminActivityPanel /> : null}
        {activeTab === "data" && user.role === "admin" ? <DataAdminPanel /> : null}
        {activeTab === "backups" && user.role === "admin" ? <BackupsAdminPanel /> : null}
        {activeTab === "schema" && user.role === "admin" ? <SchemaAdminPanel /> : null}
        {activeTab === "tags" && user.role === "admin" ? <TagsAdminPanel onChanged={onChanged} /> : null}
      </div>
    </section>
  );
}
