@echo off
chcp 65001 >nul
echo 正在添加 Windows 防火墙放行规则（端口 3456）...
netsh advfirewall firewall add rule name="Zhixia AI 3456" dir=in action=allow protocol=TCP localport=3456
echo.
echo 完成。如果手机还是连不上，请确认手机和电脑在同一个 Wi-Fi 下。
pause
