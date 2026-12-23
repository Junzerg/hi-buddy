; Fork-only: DataCloak secure-space (DACS) install protection. The upstream
; installer has no secure-space concept, so everything lives in this file;
; upstream-maintained files only carry calls into it (scripts/installer.nsh
; customInit and the InstallerCheckManagedSpaceInstall call in path.nsh's
; InstallerPreflight), keeping upstream sync conflicts minimal.
;
; Inside the space every fixed drive except the managed ones is a captured
; overlay: installs there appear to succeed but the application is untrusted
; and loses login, so installs must target a managed drive.
;
; What the automated harness cannot see and only manual verification in a real
; space can cover: the "本地空间" volume-label suffix recognition, the WMI
; no-size fixed-drive query and its cscript output parsing, and end-to-end
; space behavior — a fresh install defaults onto the managed drive, a
; user-selected non-managed path is blocked, /D= onto the managed drive
; installs where asked, /D= off it exits 2 without installing, and an in-space
; update of a host-registered C:\ location migrates onto the managed drive.
;
; Harness self-check: run scripts/test-installer-space.mjs from a sandbox
; console once and confirm the environment-dependent stages are skipped with
; the "(secure-space host)" note (about 21 passed). The harness label probe
; reads through System.IO.DriveInfo (in-process kernel32) because Get-Volume
; answers through CIM, whose unsandboxed WMI service reports the host view
; where the space suffix is invisible (confirmed in-space 2026-12-23).
;
; Runtime mirror: apps/desktop/src/secure-space.ts probes the same two gates
; when the packaged Windows Desktop starts. Detection contract (keep both
; sides in sync):
;   1. %PROGRAMDATA%\DCubeAgent\Config\diskpath_setting.txt exists (existence only);
;   2. a fixed drive (GetDriveTypeW == 3) carries a volume label ending with
;      U+672C U+5730 U+7A7A U+95F4 ("本地空间"), compared without trimming;
;   3. drive identity is read through kernel32, never WMI/CIM, whose
;      unsandboxed service reports the host view inside the space.
; scripts/installer-space-logic.mjs mirrors the same gates for the harness.
; Known risk shared with the installer loop: both call kernel32 synchronously,
; so a dead or hung fixed drive can block installation or Desktop startup; use
; koffi's async call form if that is ever reported.

Var InstallerInSpace
Var InstallerSpaceDrive

; The texts live here on purpose: as fork-only strings they bypass the locale
; JSON pipeline (key alignment, placeholder and invisible-character checks), so
; the Chinese and English texts must be edited together. The language guards
; match the generated strings.nsh convention: single-language builds define
; only their own LANG_* constant, and the makensis -WX that electron-builder
; passes by default turns warnings 7025/6030 into errors.
!ifdef LANG_SIMPCHINESE
LangString INSTALLER_PATH_IN_SPACE_SET ${LANG_SIMPCHINESE} "检测到您正在安全空间内安装。为正常登录使用，请将安装位置选择到安全空间专属磁盘下的文件夹后再安装。"
LangString INSTALLER_PATH_IN_SPACE_DRIVE ${LANG_SIMPCHINESE} "检测到您正在安全空间内安装。为正常登录使用，请将安装位置选择到安全空间专属磁盘"
LangString INSTALLER_PATH_IN_SPACE_DRIVE_TAIL ${LANG_SIMPCHINESE} " 盘下的文件夹后再安装。"
!endif
!ifdef LANG_ENGLISH
LangString INSTALLER_PATH_IN_SPACE_SET ${LANG_ENGLISH} "You are installing inside the secure workspace. To keep sign-in working, choose a folder on the workspace's dedicated drive before installing."
LangString INSTALLER_PATH_IN_SPACE_DRIVE ${LANG_ENGLISH} "You are installing inside the secure workspace. To keep sign-in working, choose a folder on the workspace's dedicated drive"
LangString INSTALLER_PATH_IN_SPACE_DRIVE_TAIL ${LANG_ENGLISH} " before installing."
!endif

; Runs once at installer startup: detects whether this machine is inside the
; secure space (any fixed drive carrying the space volume label) and, if so,
; collects the managed-drive candidates (fixed drives WMI reports without a
; size). Every drive inside the space reports the same space volume identity,
; so only WMI tells them apart; the query runs through cscript to avoid the
; PowerShell warm-up measured in the space. Writes inside the space fail unless
; the target is a managed drive, and every other writable target is captured
; and loses login, so installs must target one of these drives only. Uses
; $0-$6 only.
Function InstallerResolveSecureSpace
    StrCpy $InstallerInSpace ""
    StrCpy $InstallerSpaceDrive ""
    ExpandEnvStrings $0 "%PROGRAMDATA%"
    ${IfNot} ${FileExists} "$0\DCubeAgent\Config\diskpath_setting.txt"
        Return
    ${EndIf}
    StrCpy $5 67
    ${Do}
        IntFmt $6 "%c" $5
        StrCpy $0 "$6:\"
        System::Call 'kernel32::GetDriveTypeW(w r0) i.r1'
        ${If} $1 == 3
            System::Call 'kernel32::GetVolumeInformationW(w r0, w .r1, i ${NSIS_MAX_STRLEN}, p 0, p 0, p 0, p 0, i 0) i.r2'
            ${If} $2 != 0
                StrLen $3 $1
                ${If} $3 >= 4
                    IntOp $3 $3 - 4
                    StrCpy $4 $1 "" $3
                    ${If} $4 == "${U+672C}${U+5730}${U+7A7A}${U+95F4}"
                        StrCpy $InstallerInSpace "1"
                        ${Break}
                    ${EndIf}
                ${EndIf}
            ${EndIf}
        ${EndIf}
        IntOp $5 $5 + 1
        ${If} $5 > 90
            ${Break}
        ${EndIf}
    ${Loop}
    ${If} $InstallerInSpace != "1"
        Return
    ${EndIf}
    FileOpen $5 "$PLUGINSDIR\managed-drive.js" w
    ${If} $5 == ""
        Return
    ${EndIf}
    FileWrite $5 "var e = new Enumerator(GetObject($\"winmgmts:\\\\.\\root\\cimv2$\").ExecQuery($\"SELECT DeviceID FROM Win32_LogicalDisk WHERE DriveType = 3 AND (Size IS NULL OR Size = 0)$\"));$\r$\n"
    FileWrite $5 "var s = $\"$\";$\r$\n"
    FileWrite $5 "for (; !e.atEnd(); e.moveNext()) s += e.item().DeviceID;$\r$\n"
    FileWrite $5 "WScript.Echo(s);$\r$\n"
    FileClose $5
    nsExec::ExecToStack 'cscript //nologo "$PLUGINSDIR\managed-drive.js"'
    Pop $5
    Pop $6
    ${If} $5 != 0
        Return
    ${EndIf}
    ${Do}
        StrCpy $4 $6 "" -1
        ${If} $4 == "$\r"
        ${OrIf} $4 == "$\n"
        ${OrIf} $4 == " "
            StrCpy $6 $6 -1
        ${Else}
            ${ExitDo}
        ${EndIf}
    ${Loop}
    StrCpy $0 $6
    Call InstallerNormalizeManagedDrives
    StrCpy $InstallerSpaceDrive $0
FunctionEnd

; Validates raw WMI output shaped as concatenated "X:" entries, returning it
; unchanged, or "" when the shape is wrong (odd length or a missing colon at
; an odd offset). The input and the result both live in $0; uses $1-$3 only.
Function InstallerNormalizeManagedDrives
    StrLen $1 $0
    IntOp $2 $1 & 1
    ${If} $2 != 0
        StrCpy $0 ""
        Return
    ${EndIf}
    StrCpy $2 1
    ${Do}
        ${If} $2 >= $1
            ${ExitDo}
        ${EndIf}
        StrCpy $3 $0 1 $2
        ${If} $3 != ":"
            StrCpy $0 ""
            Return
        ${EndIf}
        IntOp $2 $2 + 2
    ${Loop}
FunctionEnd

; A fresh install inside the secure space starts on the managed drive so users
; never meet the later block. A registered location on a managed drive is a
; real installation and keeps its path; a registration anywhere else cannot be
; trusted, because the string alone does not prove an install exists there, so
; the default still moves to the managed drive. An explicit /D= target is a
; deliberate choice and wins over this default; the same GetDParameter scan the
; template uses decides, so the two can never disagree. Uses $0-$4 only;
; GetDParameter preserves $R5-$R9 itself.
Function InstallerSelectManagedDrive
    ${If} $InstallerInSpace != "1"
    ${OrIf} $InstallerSpaceDrive == ""
        Return
    ${EndIf}
    ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" "InstallLocation"
    ${If} $0 != ""
        StrCpy $1 $0 1
        StrCpy $2 0
        ${Do}
            StrCpy $3 $InstallerSpaceDrive 2 $2
            ${If} $3 == ""
                ${ExitDo}
            ${EndIf}
            StrCpy $4 $3 1
            ${If} $4 == $1
                Return
            ${EndIf}
            IntOp $2 $2 + 2
        ${Loop}
    ${EndIf}
    !insertmacro GetDParameter $0
    ${If} $0 != ""
        Return
    ${EndIf}
    StrCpy $0 $InstallerSpaceDrive 2
    StrCpy $InstallerPath "$0\Programs\${APP_FILENAME}"
FunctionEnd

; Blocks secure-space installs that do not target a managed drive; the
; application is only trusted when installed there, and every other writable
; target is captured and loses login. Updates are checked like fresh installs:
; a registered path alone does not prove a trusted install, and a genuine
; update on a managed drive passes the letter comparison anyway. When no
; managed drive can be identified, nothing is trusted, so the install is
; rejected outright. Clears $InstallerError itself so it never inherits a
; stale verdict. Uses $0-$3 only.
Function InstallerCheckManagedSpaceInstall
    StrCpy $InstallerError ""
    ${If} $InstallerInSpace != "1"
        Return
    ${EndIf}
    ${If} $InstallerSpaceDrive == ""
        StrCpy $InstallerError "$(INSTALLER_PATH_IN_SPACE_SET)"
        Return
    ${EndIf}
    ; The candidates are stored as concatenated "X:" entries; search for the
    ; target letter (case-insensitive) instead of demanding a single candidate.
    StrCpy $0 $InstallerPath 1
    StrCpy $1 0
    ${Do}
        StrCpy $2 $InstallerSpaceDrive 2 $1
        ${If} $2 == ""
            ${ExitDo}
        ${EndIf}
        StrCpy $3 $2 1
        ${If} $3 == $0
            Return
        ${EndIf}
        IntOp $1 $1 + 2
    ${Loop}
    StrLen $2 $InstallerSpaceDrive
    ${If} $2 == 2
        StrCpy $1 $InstallerSpaceDrive 1
        ; The spacing around the letter lives here, not in the locale keys, so
        ; neither language depends on invisible whitespace.
        StrCpy $InstallerError "$(INSTALLER_PATH_IN_SPACE_DRIVE) $1$(INSTALLER_PATH_IN_SPACE_DRIVE_TAIL)"
    ${Else}
        StrCpy $InstallerError "$(INSTALLER_PATH_IN_SPACE_SET)"
    ${EndIf}
FunctionEnd
