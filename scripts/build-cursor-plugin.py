"""生成可嵌入上位机的 Cursor 扩展包，不包含用户配置或凭据。"""
from pathlib import Path
import json,zipfile

root=Path(__file__).resolve().parents[1]
plugin=root/'plugins/cursor'
version=json.loads((plugin/'package.json').read_text(encoding='utf8'))['version']
manifest=f'''<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
<Metadata><Identity Language="en-US" Id="ai-micro-cursor" Version="{version}" Publisher="ai-micro"/><DisplayName>AI Micro · Cursor</DisplayName><Description xml:space="preserve">AI Micro 6-session key integration</Description><Tags>ai-micro</Tags><Categories>Other</Categories><GalleryFlags>Public</GalleryFlags><Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.96.0"/><Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="ui"/></Properties></Metadata>
<Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/>
<Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets></PackageManifest>'''
files={'extension.vsixmanifest':manifest.encode(), '[Content_Types].xml':b'<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="json" ContentType="application/json"/><Default Extension="cjs" ContentType="application/javascript"/><Default Extension="vsixmanifest" ContentType="text/xml"/></Types>'}
for name in ['package.json','adapter.cjs','extension.cjs']:files['extension/'+name]=(plugin/name).read_bytes()
files['extension/bridge.cjs']=(root/'plugins/shared/bridge.cjs').read_bytes()
out=plugin/'ai-micro-cursor.vsix'
with zipfile.ZipFile(out,'w',zipfile.ZIP_DEFLATED) as archive:
 for name,data in files.items():
  info=zipfile.ZipInfo(name,date_time=(2026,11,13,0,0,0));info.compress_type=zipfile.ZIP_DEFLATED;archive.writestr(info,data)
print(f'Cursor extension {version} built: {out}')
