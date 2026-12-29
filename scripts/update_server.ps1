# 平台服务器升级：备份数据库 → 执行迁移 → 重启服务 → 检查页面。任何一步失败都会停下，服务保持原样运行。
# 用法（管理员 PowerShell，在 E:\OmniQA-PG-Stage 下）：
#   git pull --ff-only
#   powershell -ExecutionPolicy Bypass -File scripts\update_server.ps1
# 加 -Check 只检查，不做任何改动。数据库地址取自服务配置，不使用 .env，也不会显示密码。
param([switch]$Check, [string]$Service = 'OmniQAService', [string]$BackupDir = 'E:\OmniQA-PG-Stage-backup')
$ErrorActionPreference = 'Stop'
function Stop-Update($m) { Write-Host "已停止：$m" -ForegroundColor Red; exit 1 }

$svc = Get-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Services\$Service\Parameters"
$python = $svc.Application; $root = $svc.AppDirectory
Set-Location $root
foreach ($e in @($svc.AppEnvironmentExtra)) { if ($e -match '^([^=]+)=(.*)$') { [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process') } }
if ($env:APP_DATABASE_URL -notmatch '^postgresql(\+\w+)?://([^:]+):([^@]*)@([^:/]+):?(\d*)/([^?]+)') { Stop-Update '服务配置里没有 PostgreSQL 地址' }
$db = @{ user = $Matches[2]; pass = [Uri]::UnescapeDataString($Matches[3]); host = $Matches[4]; port = $(if ($Matches[5]) { $Matches[5] } else { '5432' }); name = $Matches[6] }
$port = if ($svc.AppParameters -match '--port\s+(\d+)') { $Matches[1] } else { '8000' }

# alembic 把日志写到标准错误，PowerShell 5.1 会误当成失败，因此只看退出码
function Invoke-Alembic { $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; $out = & $python -X utf8 -m alembic @args 2>&1 | ForEach-Object { "$_" }; $code = $LASTEXITCODE; $ErrorActionPreference = $old; if ($code -ne 0) { $out | Select-Object -Last 8 | Write-Host; Stop-Update "alembic $args 失败，数据库改动已回滚" }; $out }
$current = "$(Invoke-Alembic current | Where-Object { $_ -match '^\w+( \(head\))?$' })"
$head = "$(Invoke-Alembic heads | Where-Object { $_ -match '\(head\)' })"
$pgDump = Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\pg_dump.exe' | Sort-Object FullName | Select-Object -Last 1
Write-Host "代码版本：$(git log --oneline -1)"
Write-Host "数据库版本：$current；代码需要：$head"
if (-not $pgDump) { Stop-Update '找不到 pg_dump.exe，无法备份' }
if (-not (Test-Path $BackupDir)) { Stop-Update "备份目录不存在：$BackupDir" }
if ($Check) { Write-Host '检查完成，没有做任何改动。' -ForegroundColor Green; exit 0 }

if ($current.Split(' ')[0] -ne $head.Split(' ')[0]) {
    $file = Join-Path $BackupDir ("omniqa_{0:yyyyMMdd_HHmmss}.dump" -f (Get-Date))
    $env:PGPASSWORD = $db.pass
    & $pgDump.FullName -h $db.host -p $db.port -U $db.user -d $db.name -Fc -f $file
    $code = $LASTEXITCODE; $env:PGPASSWORD = $null
    if ($code -ne 0 -or (Get-Item $file).Length -lt 10KB) { Stop-Update '数据库备份失败' }
    Write-Host "已备份：$file（$([math]::Round((Get-Item $file).Length / 1MB, 1)) MB）"
    Invoke-Alembic upgrade head | Out-Null
    Write-Host "迁移完成：$(Invoke-Alembic current | Where-Object { $_ -match '^\w+( \(head\))?$' })"
} else { Write-Host '数据库已是最新，不需要迁移。' }

Restart-Service $Service
foreach ($i in 1..40) {
    Start-Sleep -Seconds 1
    try { if ((Invoke-WebRequest "http://127.0.0.1:$port/mobile" -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200) { Write-Host "升级完成，服务正常（用时约 $i 秒）。" -ForegroundColor Green; exit 0 } } catch { }
}
Stop-Update "服务重启后没有响应，请查看 $($svc.AppStderr)"
