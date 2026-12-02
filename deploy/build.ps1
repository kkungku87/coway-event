# 카페24 AI 스페이스에 올릴 묶음을 aispace_files\cowaysmart\ 에 만듭니다.
#   server\*.js, package.json, package-lock.json, views\ → 서버
#   landing\event.html(→ index.html), privacy·terms·thanks·login, img\, data\ → public\
# 사용법:  powershell -ExecutionPolicy Bypass -File deploy\build.ps1 [-AllowIndexing]
#   -AllowIndexing : 정식 오픈 때만 (검색 노출 허용). 시험 배포는 전체 차단
param([switch]$AllowIndexing)

$root = Split-Path $PSScriptRoot -Parent
$out  = Join-Path $root 'aispace_files\cowaysmart'
$srv  = Join-Path $root 'server'
$web  = Join-Path $root 'landing'

New-Item -ItemType Directory -Force $out | Out-Null
Get-ChildItem $out -Force | Remove-Item -Recurse -Force
New-Item -ItemType Directory -Force (Join-Path $out 'views'), (Join-Path $out 'public\img'), (Join-Path $out 'public\data') | Out-Null

foreach ($f in 'server.js','auth.js','notify.js','leads.js','staff.js','logs.js','site.js','traffic.js','content.js','alimtalk.js','package.json','package-lock.json') { Copy-Item (Join-Path $srv $f) $out }
Copy-Item (Join-Path $srv 'views\manage.html') (Join-Path $out 'views')

Copy-Item (Join-Path $web 'event.html') (Join-Path $out 'public\index.html')
foreach ($f in 'privacy.html','terms.html','thanks.html','login.html') { Copy-Item (Join-Path $web $f) (Join-Path $out 'public') }
Copy-Item (Join-Path $web 'data\products.js') (Join-Path $out 'public\data')
# 페이지에서 실제로 쓰는 사진만 (제품 투명 PNG 20장 + 사은품 8장)
# 사진은 WebP만 올림 (원본 PNG·JPG는 landing\img 에 보관만, 페이지는 쓰지 않음)
Get-ChildItem (Join-Path $web 'img') -File -Filter *.webp | Copy-Item -Destination (Join-Path $out 'public\img')
# 색상별 제품 사진 (img\c\제품-기능-색상.webp)
New-Item -ItemType Directory -Force (Join-Path $out 'public\img\c') | Out-Null
Copy-Item (Join-Path $web 'img\c\*.webp') (Join-Path $out 'public\img\c')

$robots = if ($AllowIndexing) { "User-agent: *`nAllow: /`nDisallow: /manage`nDisallow: /thanks`nDisallow: /api/" } else { "User-agent: *`nDisallow: /" }
Set-Content -Path (Join-Path $out 'public\robots.txt') -Value $robots -Encoding ascii -NoNewline

Get-ChildItem $out -Recurse -File | ForEach-Object { "{0}`t{1}" -f $_.FullName.Substring($out.Length + 1).Replace('\', '/'), $_.Length }
