param([Parameter(Mandatory=$true)][string]$InputFile)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$taskRoot = Split-Path -Parent $PSScriptRoot
$taskRequestRoot = [IO.Path]::GetFullPath((Join-Path $taskRoot 'state\dialog-requests')) + [IO.Path]::DirectorySeparatorChar
$taskInputPath = [IO.Path]::GetFullPath($InputFile)
if (-not $taskInputPath.StartsWith($taskRequestRoot,[StringComparison]::OrdinalIgnoreCase)) { throw 'Dialog request path is outside the integration directory.' }
$taskRequest = Get-Content -LiteralPath $taskInputPath -Raw -Encoding UTF8 | ConvertFrom-Json
$taskTargetPid = [int]$taskRequest.pid
$taskProcess = Get-Process -Id $taskTargetPid -ErrorAction Stop
if ($taskProcess.ProcessName -ne 'Revit' -or -not [String]::Equals($taskProcess.Path,$taskRequest.revitExe,[StringComparison]::OrdinalIgnoreCase)) { throw 'Refusing to inspect a non-Revit process.' }
if ([Math]::Abs(($taskProcess.StartTime.ToUniversalTime() - [DateTime]::Parse($taskRequest.startedUtc).ToUniversalTime()).TotalSeconds) -gt 1) { throw 'Revit process identity changed.' }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$taskNativeCode = @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class RevitModalNative {
 public delegate bool EnumProc(IntPtr window,IntPtr extra);
 [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback,IntPtr extra);
 [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent,EnumProc callback,IntPtr extra);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window,out int process);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
 [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr window);
 [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr window);
 [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr window,uint command);
 [DllImport("user32.dll")] public static extern bool IsChild(IntPtr parent,IntPtr child);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr window,StringBuilder name,int size);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr window,StringBuilder text,int size);
 [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr window);
 [DllImport("user32.dll",EntryPoint="GetWindowLongW")] public static extern int GetWindowLong(IntPtr window,int index);
 [DllImport("user32.dll",SetLastError=true)] public static extern bool PostMessage(IntPtr window,uint message,IntPtr wparam,IntPtr lparam);
}
'@
Add-Type -TypeDefinition $taskNativeCode
$script:taskHandles = New-Object 'System.Collections.Generic.List[System.IntPtr]'
$taskCallback = [RevitModalNative+EnumProc]{ param([IntPtr]$window,[IntPtr]$extra)
    $taskWindowPid = 0
    [void][RevitModalNative]::GetWindowThreadProcessId($window,[ref]$taskWindowPid)
    if ($taskWindowPid -eq $taskTargetPid -and [RevitModalNative]::IsWindowVisible($window) -and [RevitModalNative]::IsWindowEnabled($window)) { $script:taskHandles.Add($window) }
    return $true
}
[void][RevitModalNative]::EnumWindows($taskCallback,[IntPtr]::Zero)
$taskDialogs = New-Object 'System.Collections.Generic.List[object]'
$taskElementMap = @{}
foreach ($taskHandle in $script:taskHandles) {
    try {
        $taskOwner = [RevitModalNative]::GetWindow($taskHandle,4)
        $taskClass = New-Object Text.StringBuilder 256
        [void][RevitModalNative]::GetClassName($taskHandle,$taskClass,256)
        # Exclude the Revit model window and ordinary modeless palettes.
        if ($taskOwner -eq [IntPtr]::Zero -and $taskClass.ToString() -ne '#32770') { continue }
        $taskElement = [System.Windows.Automation.AutomationElement]::FromHandle($taskHandle)
        $taskWindowPattern = $null
        $taskModal = $false
        if ($taskElement.TryGetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern,[ref]$taskWindowPattern)) { $taskModal = $taskWindowPattern.Current.IsModal }
        if (-not $taskModal -and $taskOwner -ne [IntPtr]::Zero) { $taskModal = -not [RevitModalNative]::IsWindowEnabled($taskOwner) }
        if (-not $taskModal -and $taskClass.ToString() -ne '#32770') { continue }
        $taskTitle = $taskElement.Current.Name
        $taskNodes = $taskElement.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
        $taskTexts = New-Object 'System.Collections.Generic.List[string]'
        $taskButtons = New-Object 'System.Collections.Generic.List[object]'
        $taskButtonElements = New-Object 'System.Collections.Generic.List[object]'
        for ($taskIndex = 0; $taskIndex -lt [Math]::Min(500,$taskNodes.Count); $taskIndex++) {
            $taskNode = $taskNodes[$taskIndex]
            $taskCurrent = $taskNode.Current
            if ($taskCurrent.IsPassword -or $taskCurrent.IsOffscreen) { continue }
            $taskName = $taskCurrent.Name
            if ($taskCurrent.ControlType -eq [System.Windows.Automation.ControlType]::Button) {
                $taskParent = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($taskNode)
                if ($taskParent -and $taskParent.Current.ControlType -eq [System.Windows.Automation.ControlType]::TitleBar) { continue }
                $taskButtons.Add([ordered]@{ id=('b' + $taskButtons.Count); label=$taskName; enabled=$taskCurrent.IsEnabled; automationId=$taskCurrent.AutomationId })
                $taskButtonElements.Add(@{ element=$taskNode; handle=[IntPtr]$taskCurrent.NativeWindowHandle })
            } elseif ($taskName -and $taskCurrent.ControlType -in @([System.Windows.Automation.ControlType]::Text,[System.Windows.Automation.ControlType]::Document,[System.Windows.Automation.ControlType]::ListItem,[System.Windows.Automation.ControlType]::TreeItem,[System.Windows.Automation.ControlType]::DataItem)) {
                if (-not $taskTexts.Contains($taskName)) { $taskTexts.Add($taskName) }
            }
        }
        # Standard Revit TaskDialogs expose native push buttons even when their
        # accessibility provider omits those controls (notably on restored desktops).
        $script:taskNativeButtons = New-Object 'System.Collections.Generic.List[object]'
        $taskChildCallback = [RevitModalNative+EnumProc]{ param([IntPtr]$child,[IntPtr]$extra)
            $taskChildPid = 0
            [void][RevitModalNative]::GetWindowThreadProcessId($child,[ref]$taskChildPid)
            $taskChildClass = New-Object Text.StringBuilder 128
            [void][RevitModalNative]::GetClassName($child,$taskChildClass,128)
            $taskStyle = [RevitModalNative]::GetWindowLong($child,-16) -band 15
            if ($taskChildPid -eq $taskTargetPid -and $taskChildClass.ToString() -eq 'Button' -and $taskStyle -in @(0,1,11,14,15) -and [RevitModalNative]::IsWindowVisible($child)) {
                $taskChildText = New-Object Text.StringBuilder 2048
                [void][RevitModalNative]::GetWindowText($child,$taskChildText,2048)
                if ($taskChildText.Length -gt 0) {
                    $script:taskNativeButtons.Add(@{ handle=$child; label=$taskChildText.ToString(); enabled=[RevitModalNative]::IsWindowEnabled($child); controlId=[RevitModalNative]::GetDlgCtrlID($child) })
                }
            }
            return $true
        }
        [void][RevitModalNative]::EnumChildWindows($taskHandle,$taskChildCallback,[IntPtr]::Zero)
        if ($script:taskNativeButtons.Count -gt 0) {
            $taskButtons.Clear(); $taskButtonElements.Clear()
            foreach ($taskNativeButton in $script:taskNativeButtons) {
                $taskButtons.Add([ordered]@{ id=('b' + $taskButtons.Count); label=$taskNativeButton.label; enabled=$taskNativeButton.enabled; automationId=[string]$taskNativeButton.controlId })
                $taskButtonElements.Add(@{ element=$null; handle=$taskNativeButton.handle })
            }
        }
        $taskMessage = ($taskTexts.ToArray() -join "`n")
        if ($taskMessage.Length -gt 16000) { $taskMessage = $taskMessage.Substring(0,16000) }
        $taskRestricted = (($taskTitle + "`n" + $taskMessage) -match '(?i)登录|登入|密码|验证码|身份验证|未签名|信任.*加载项|证书.*警告|sign.?in|log.?in|password|authentication|unsigned.*(file|add)|trust.*(add.in|publisher)|security.*(warning|permission)')
        $taskKey = $taskHandle.ToInt64().ToString('X')
        $taskPublic = [ordered]@{ dialog_handle=$taskKey; title=$taskTitle; message=$taskMessage; buttons=$taskButtons.ToArray(); restricted=$taskRestricted }
        $taskHashText = $taskPublic | ConvertTo-Json -Depth 6 -Compress
        $taskSha = [Security.Cryptography.SHA256]::Create()
        try { $taskHash = [BitConverter]::ToString($taskSha.ComputeHash([Text.Encoding]::UTF8.GetBytes($taskHashText))).Replace('-','').ToLowerInvariant() } finally { $taskSha.Dispose() }
        $taskPublic['snapshot_hash'] = $taskHash
        $taskDialogs.Add($taskPublic)
        $taskElementMap[$taskKey] = @{ window=$taskHandle; buttons=$taskButtonElements.ToArray(); public=$taskPublic }
    } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
}
if ($taskRequest.action -eq 'inspect') {
    [ordered]@{ pid=$taskTargetPid; dialogs=$taskDialogs.ToArray() } | ConvertTo-Json -Depth 8 -Compress
    exit 0
}
if ($taskRequest.action -ne 'click') { throw 'Unknown dialog action.' }
$taskSelected = $taskElementMap[[string]$taskRequest.dialog_handle]
if (-not $taskSelected) { throw 'Dialog is no longer present; inspect again.' }
if ($taskSelected.public.snapshot_hash -ne $taskRequest.snapshot_hash) { throw 'Dialog snapshot is stale; inspect again before choosing a button.' }
if ($taskSelected.public.restricted) { throw 'Authentication or security authorization dialog requires the user; it is not a routine model warning.' }
if ($taskRequest.button_id -notmatch '^b(\d+)$') { throw 'Invalid button identifier.' }
$taskButtonIndex = [int]$Matches[1]
if ($taskButtonIndex -ge $taskSelected.buttons.Count) { throw 'Unknown dialog button.' }
$taskButton = $taskSelected.buttons[$taskButtonIndex]
$taskButtonHandle = $taskButton.handle
$taskButtonElement = $taskButton.element
if (-not $taskButtonElement -and $taskButtonHandle -ne [IntPtr]::Zero) { $taskButtonElement = [System.Windows.Automation.AutomationElement]::FromHandle($taskButtonHandle) }
$taskInvoke = $null
$taskLegacy = $null
$taskMethod = $null
if ($taskButtonElement -and $taskButtonElement.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$taskInvoke)) {
    $taskInvoke.Invoke()
    $taskMethod = 'UIAutomation.Invoke'
}
if (-not $taskMethod) {
if ($taskButtonHandle -ne [IntPtr]::Zero -and [RevitModalNative]::IsChild($taskSelected.window,$taskButtonHandle)) {
    if (-not [RevitModalNative]::IsWindowEnabled($taskButtonHandle)) { throw 'The chosen button is disabled.' }
    $taskButtonPid = 0
    [void][RevitModalNative]::GetWindowThreadProcessId($taskButtonHandle,[ref]$taskButtonPid)
    if ($taskButtonPid -ne $taskTargetPid) { throw 'Button process identity changed.' }
    [void][RevitModalNative]::SetForegroundWindow($taskSelected.window)
    try { $taskButtonElement.SetFocus() } catch { }
    if (-not [RevitModalNative]::PostMessage($taskButtonHandle,0x00F5,[IntPtr]::Zero,[IntPtr]::Zero)) { throw 'Native button dispatch failed.' }
    $taskMethod = 'Native.ButtonClick'
} else {
    if (-not $taskButton.element.Current.IsEnabled) { throw 'The chosen button is disabled.' }
    $taskInvoke = $null
    if (-not $taskButton.element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$taskInvoke)) { throw 'This control cannot be invoked safely by MCP.' }
    $taskInvoke.Invoke()
    $taskMethod = 'UIAutomation.Invoke'
}
}
$taskClosed = $false
for ($taskWait = 0; $taskWait -lt 10; $taskWait++) {
    if (-not [RevitModalNative]::IsWindow($taskSelected.window) -or -not [RevitModalNative]::IsWindowVisible($taskSelected.window)) { $taskClosed=$true; break }
    Start-Sleep -Milliseconds 100
}
[ordered]@{ pid=$taskTargetPid; dispatched=$true; dialog_closed=$taskClosed; method=$taskMethod; dialog_handle=$taskRequest.dialog_handle; button_id=$taskRequest.button_id; button_label=$taskSelected.public.buttons[$taskButtonIndex].label; reason=$taskRequest.reason } | ConvertTo-Json -Depth 5 -Compress
