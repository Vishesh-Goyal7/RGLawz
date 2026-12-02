// Edit Windows resources natively in JavaScript so macOS builds do not need Wine.
const fs = require("fs");
const path = require("path");
const PE = require("pe-library");
const ResEdit = require("resedit");
module.exports = async ({ electronPlatformName, appOutDir, packager }) => {
  if (electronPlatformName === "darwin") {
    require("child_process").execFileSync("/usr/bin/xattr", ["-cr", path.join(appOutDir, "RGLawz.app")]);
    return;
  }
  if (electronPlatformName !== "win32") return;
  const exePath = path.join(appOutDir, `${packager.appInfo.productFilename}.exe`);
  const exe = PE.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const resources = PE.NtExecutableResource.from(exe);
  const icon = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(__dirname, "../public/logo.ico")));
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(resources.entries, 101, 1033, icon.icons.map(i => i.data));
  const version = ResEdit.Resource.VersionInfo.fromEntries(resources.entries)[0] || ResEdit.Resource.VersionInfo.createEmpty();
  version.setFileVersion(packager.appInfo.version, 1033);
  version.setProductVersion(packager.appInfo.version, 1033);
  version.setStringValues({ lang: 1033, codepage: 1200 }, {
    CompanyName: "RGLawz", FileDescription: "RGLawz", ProductName: "RGLawz",
    OriginalFilename: "RGLawz.exe", InternalName: "RGLawz",
  });
  version.outputToResourceEntries(resources.entries);
  resources.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
};
