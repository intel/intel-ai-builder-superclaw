/** English-language strings for the onboarding domain. Merged in en.ts. */
export default {
  "welcome.title": "Welcome to SuperClaw",
  "welcome.subtitle": "Let's get started",

  // ==================== Status Bar ====================
  "onboarding.starting_host": "Starting SuperClaw server...",
  "onboarding.searching_host": "Connecting to SuperClaw server...",
  "onboarding.getting_ready": "Getting everything ready",
  "onboarding.verifying": "Verifying secure handshake",
  "onboarding.create_first_workspace": "Create your first worker",
  "onboarding.create_workspace": "Create a worker",
  "onboarding.start": "Start SuperClaw",
  "onboarding.back": "Back",
  "onboarding.advanced_settings": "Advanced settings",
  "onboarding.checking_cli": "Checking OpenCode CLI...",
  "onboarding.cli_not_found": "OpenCode CLI not found.",
  "onboarding.cli_needs_update": "OpenCode CLI needs an update for serve.",
  "onboarding.cli_ready": "OpenCode CLI ready.",
  "onboarding.cli_version": "OpenCode {version}",
  "onboarding.windows_install_instruction":
    "Install OpenCode for Windows, then restart SuperClaw. Ensure opencode.exe is on PATH.",
  "onboarding.install_instruction":
    "Install OpenCode to enable the local server (no terminal required).",
  "onboarding.install": "Install OpenCode",
  "onboarding.ready_message": "OpenCode is ready to start the local server.",
  "onboarding.resolved_path": "Resolved path",
  "onboarding.version": "Version",
  "onboarding.search_notes": "Search notes",
  "onboarding.serve_help": "serve --help output",
  "onboarding.workspace_folder_label":
    "A worker is a folder with its own skills, plugins, and commands.",
  "onboarding.theme_label": "Theme",
  "onboarding.theme_current": "Current: {mode}",
  "onboarding.theme_system": "System",
  "onboarding.theme_light": "Light",
  "onboarding.theme_dark": "Dark",
  "onboarding.access_label": "Access",
  "onboarding.folders_allowed": "{count} folder{plural} allowed",
  "onboarding.manage_access_hint":
    "You can manage access in advanced settings.",
  "onboarding.open_settings_hint":
    "Need engine or access options? Open Settings.",
  "onboarding.open_settings": "Open Settings",
  "onboarding.add_folder_path": "Add folder path",
  "onboarding.pick": "Pick",
  "onboarding.add": "Add",
  "onboarding.remove": "Remove",
  "onboarding.cli_label": "OpenCode CLI",
  "onboarding.cli_checking": "Checking install...",
  "onboarding.cli_not_found_hint":
    "Not found. Install to run the local server.",
  "onboarding.cli_version_installed": "Installed",
  "onboarding.cli_recheck": "Re-check",
  "onboarding.cli_install_commands":
    "Install OpenCode with one of the commands below, then restart SuperClaw.",
  "onboarding.show_search_notes": "Show search notes",
  "onboarding.last_checked": "Last checked {time}",
  "onboarding.fix_migration": "Fix migration",
  "onboarding.fixing_migration": "Fixing migration...",
  "onboarding.fix_migration_hint":
    "Stops local engine, runs opencode db migrate, then retries startup.",
  "onboarding.remote_workspace_title": "Connect to SuperClaw server",
  "onboarding.remote_workspace_description":
    "Connect to a SuperClaw server to access a worker from anywhere.",
  "onboarding.remote_workspace_action": "Connect",
  "onboarding.remote_workspace_card_title": "Connect a remote worker",
  "onboarding.remote_workspace_card_description":
    "Connect to a SuperClaw server to access a shared worker.",
  "onboarding.welcome_title": "How would you like to run SuperClaw today?",
  "onboarding.run_local": "Run locally",
  "onboarding.run_local_description":
    "SuperClaw runs locally and keeps your work private.",
  "onboarding.engine_running": "Engine already running",
  "onboarding.attach_description":
    "Attach to the existing session on this device.",
  "onboarding.attach": "Attach",
  "onboarding.remember_choice": "Remember my choice for next time",
  "onboarding.authorize_folder": "Authorize folder",
  "onboarding.choose_workspace_folder": "Choose worker folder",

  // ==================== Common ====================
  "tour.attach_files.title": "Files in this chat",
  "tour.attach_files.body":
    "Open this panel to see the files this chat generated, the files you attached, and the workspace files it used. Open, reveal, or delete them from here.",
  "tour.choose_agent.title": "Choose an Agent",
  "tour.choose_agent.body":
    "Agents are specialized modes. Default agent handles most tasks; switch to other agents for more specific workflows.",
  "tour.model_selection.title": "Model Selection",
  "tour.model_selection.body":
    "Select which model powers your current session. Local models keep data private; Cloud models offer the most capabilities. Auto Route lets the agent intelligently choose between local and cloud models based on your task.",
  "tour.model_selection.cloud_only.body":
    "Cloud models offer the most capabilities. Add a provider and API key to get started, or enable Local models by configuring Edge server in Settings → Model Routing.",
  "tour.sessions.title": "Start a New Task",
  "tour.sessions.body":
    "Press New Task to start fresh or jump back into any past conversation to continue where you left off.",
  "tour.data_usage.title": "Data & Usage",
  "tour.data_usage.body":
    "Monitor your token usage across all tasks in this workspace.",
  "tour.advanced_config.title": "Settings",
  "tour.advanced_config.body":
    "Configure models, scheduler, skills, MCP, channels, and agent settings. Customize how SuperClaw works to fit your needs.",
  "tour.nav.skip": "Skip tour",
  "tour.nav.close": "Close tour",
  "tour.nav.back": "Back",
  "tour.nav.next": "Next",
  "tour.nav.done": "Done",
  // ==================== zh-parity wiring batch 2026-06-04 (settings/identities/dashboard/scheduled) ====================
} as const;
