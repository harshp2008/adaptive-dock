# Adaptive Dock

<p align="center">
  <strong>Intelligent, context-aware dock visibility management for GNOME Shell</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/GNOME%20Shell-46%20%7C%2047%20%7C%2048%20%7C%2049%20%7C%2050-blue?style=flat-square&logo=gnome" alt="GNOME Shell 46-50" />
  <img src="https://img.shields.io/badge/Supports-Dash%20to%20Dock%20%7C%20Ubuntu%20Dock-orange?style=flat-square" alt="Dash to Dock Supported" />
  <img src="https://img.shields.io/badge/Display-Wayland%20%7C%20X11-green?style=flat-square" alt="Wayland & X11" />
  <img src="https://img.shields.io/badge/UI-Libadwaita%20%2F%20GTK4-purple?style=flat-square" alt="Libadwaita / GTK4" />
</p>

---

**Adaptive Dock** automatically shows or hides your dock based on what you are doing. Keep your dock visible while multitasking or messaging, and automatically hide it when coding, reading, or browsing.

Designed as an intelligent companion for **[Dash to Dock](https://github.com/micheleg/dash-to-dock)** and **Ubuntu Dock**.

---

## ⚡ Quick Install (One-Liner)

Install or update Adaptive Dock directly in your terminal without needing to clone the repository:

```bash
curl -sSL https://raw.githubusercontent.com/harshp2008/Adaptive-Dock/main/install.sh | bash
```

This installs the latest GitHub release, currently **v1.0.2**, which has the same extension code as `main`. It does not include the per-screen dock work (see [Limits](#-limits-and-known-problems)).

After installing:
1. **Wayland**: Log out and log back in (or on **X11**, press `Alt + F2`, type `r`, and hit `Enter`).
2. **Enable the extension**:
   ```bash
   gnome-extensions enable adaptive-dock@harsh.patel
   ```
3. **Open preferences**:
   ```bash
   gnome-extensions prefs adaptive-dock@harsh.patel
   ```

---

## ✨ Main Features

- 🎯 **Per-Application & Workspace Rules**: Set individual dock visibility (`Default`, `Show dock`, or `Hide dock`) for any installed app and workspace.
- 🔄 **Bypass Mode**: Companion overlays, clipboard managers (like Win11Clip), and popup utilities preserve whatever dock state the previous app had without triggering unwanted changes.
- ⌨️ **Dual-Scope Shortcuts**:
  - `Shift + Super + D`: Toggles dock visibility for the focused app or window.
  - `Shift + Super + W`: Toggles the dock visibility baseline for the active workspace.
- 🔔 **Native Floating Indicators (OSD)**: On-screen display pills provide instant visual feedback on state changes, with a customizable bottom offset to prevent visual overlap with docks.
- 🧠 **Session Memory & Granular Isolation**: Quick shortcut toggles apply in memory for your current session without overwriting permanent disk rules. Choose global per-window or per-app isolation with individual app exception overrides.
- 🗂️ **Dynamic Workspace Management**: Rename workspaces system-wide and append new workspaces with pre-configured dock behaviors directly inside the settings UI.
- 🖐️ **Screen Edge Reveal Control**: Prevent accidental dock popups by controlling edge-hover reveals, pressure thresholds, animation times, and display delays.

---

## ⌨️ Keyboard Shortcuts

| Shortcut | Description |
|---|---|
| `Shift + Super + D` | Toggle dock visibility for the active app / window |
| `Shift + Super + W` | Toggle dock visibility baseline for the active workspace |

*Shortcuts can be customized or rebound in **Preferences > General > Keyboard Shortcuts**.*

---

## 📋 Requirements

- **GNOME Shell**: 46, 47, 48, 49, or 50 declared; tested on 46 (Wayland) only
- **Supported Dock Extension**: [Dash to Dock](https://github.com/micheleg/dash-to-dock) or Ubuntu Dock
- **Display Server**: Wayland or X11

---

## 🛠️ Manual Source Installation

<details>
<summary><strong>Click to expand source instructions</strong></summary>

```bash
git clone https://github.com/harshp2008/Adaptive-Dock.git
cd Adaptive-Dock
chmod +x install.sh
./install.sh
```

To build a distributable `.zip` archive:
```bash
make zip
```

To remove the extension again (your rule files are kept):
```bash
./uninstall.sh
```
</details>

---

## 🔎 Limits and known problems

- **One setting for all screens.** With more than one monitor, showing or hiding the dock changes it on every screen. Per-screen control exists on the branch [`fix/per-screen-dock`](https://github.com/harshp2008/adaptive-dock/tree/fix/per-screen-dock), which is not merged or released.
- **Your dock settings are changed.** Adaptive Dock turns Dash to Dock's autohide on and its fixed mode off, and sets push-to-show from its own hover switch. Disabling or uninstalling it does not put them back.
- **No automated tests** on `main` yet.
- An outside review of the preferences window on `fix/per-screen-dock` (24 Dec 2026) is in [docs/ux-audit-2026-12-24.md](docs/ux-audit-2026-12-24.md). Nothing in it is fixed yet.
- Open bugs and next work are listed in [docs/STATUS.md](docs/STATUS.md).

---

## 📚 Documentation

- [Architecture](docs/ARCHITECTURE.md): files, how a dock state is decided, checks and releases
- [Status](docs/STATUS.md): done, to do, open bugs
- [Experiment records](docs/05-experiments/README.md)

---

## 📄 License

This project is licensed under the [GNU General Public License v3.0](https://www.gnu.org/licenses/gpl-3.0.html).
