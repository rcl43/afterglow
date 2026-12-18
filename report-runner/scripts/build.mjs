// Packs the web resources and ribbon into an importable unmanaged solution zip:
//   dist/AfterglowReportRunner_<version>.zip
// No dependencies and no Power Platform CLI needed.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { zip } from "./zip.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "solution/solution.json"), "utf8"));
const ribbon = readFileSync(join(root, "solution/ribbon.xml"), "utf8").trim();

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const VERSION_ATTRS = 'OrganizationVersion="9.2.0.0" OrganizationSchemaType="Standard" CRMServerServiceabilityVersion="9.2.0.0"';

// Web resource files live flat in the zip; customizations.xml maps each to its name.
const zipPath = (wr) => `WebResources/${wr.name.replace(/[^a-z0-9.]/gi, "")}${wr.id.replace(/-/g, "")}`;

function solutionXml() {
  const p = manifest.publisher;
  const roots = [
    `      <RootComponent type="50" schemaName=":RibbonDiffXml" behavior="0" />`,
    ...manifest.webResources.map((wr) => `      <RootComponent type="61" schemaName="${esc(wr.name)}" behavior="0" />`),
  ].join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>
<ImportExportXml version="9.2.0.0" SolutionPackageVersion="9.2" languagecode="1033" generatedBy="CrmLive" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ${VERSION_ATTRS}>
  <SolutionManifest>
    <UniqueName>${esc(manifest.uniqueName)}</UniqueName>
    <LocalizedNames>
      <LocalizedName description="${esc(manifest.displayName)}" languagecode="1033" />
    </LocalizedNames>
    <Descriptions>
      <Description description="${esc(manifest.description)}" languagecode="1033" />
    </Descriptions>
    <Version>${esc(manifest.version)}</Version>
    <Managed>0</Managed>
    <Publisher>
      <UniqueName>${esc(p.uniqueName)}</UniqueName>
      <LocalizedNames>
        <LocalizedName description="${esc(p.displayName)}" languagecode="1033" />
      </LocalizedNames>
      <Descriptions />
      <EMailAddress xsi:nil="true"></EMailAddress>
      <SupportingWebsiteUrl xsi:nil="true"></SupportingWebsiteUrl>
      <CustomizationPrefix>${esc(p.prefix)}</CustomizationPrefix>
      <CustomizationOptionValuePrefix>${Number(p.optionValuePrefix)}</CustomizationOptionValuePrefix>
      <Addresses />
    </Publisher>
    <RootComponents>
${roots}
    </RootComponents>
    <MissingDependencies />
  </SolutionManifest>
</ImportExportXml>
`;
}

function customizationsXml() {
  const resources = manifest.webResources
    .map(
      (wr) => `    <WebResource>
      <WebResourceId>{${wr.id}}</WebResourceId>
      <Name>${esc(wr.name)}</Name>
      <DisplayName>${esc(wr.displayName)}</DisplayName>
      <WebResourceType>${Number(wr.type)}</WebResourceType>
      <IntroducedVersion>1.0.0.0</IntroducedVersion>
      <IsEnabledForMobileClient>0</IsEnabledForMobileClient>
      <IsAvailableForMobileOffline>0</IsAvailableForMobileOffline>
      <IsCustomizable>1</IsCustomizable>
      <CanBeDeleted>1</CanBeDeleted>
      <IsHidden>0</IsHidden>
      <FileName>/${zipPath(wr)}</FileName>
    </WebResource>`,
    )
    .join("\n");
  const ribbonBody = ribbon.replace(/^<RibbonDiffXml>/, "").replace(/<\/RibbonDiffXml>$/, "");
  return `<?xml version="1.0" encoding="utf-8"?>
<ImportExportXml xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ${VERSION_ATTRS}>
  <Entities />
  <Roles />
  <Workflows />
  <FieldSecurityProfiles />
  <Templates />
  <RibbonDiffXml>${ribbonBody}</RibbonDiffXml>
  <EntityMaps />
  <EntityRelationships />
  <OrganizationSettings />
  <optionsets />
  <WebResources>
${resources}
  </WebResources>
  <CustomControls />
  <EntityDataProviders />
  <Languages>
    <Language>1033</Language>
  </Languages>
</ImportExportXml>
`;
}

function contentTypes() {
  const overrides = manifest.webResources
    .map((wr) => `<Override PartName="/${zipPath(wr)}" ContentType="application/octet-stream" />`)
    .join("");
  return `<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/octet-stream" />${overrides}</Types>`;
}

export function build() {
  const entries = [
    { name: "[Content_Types].xml", data: Buffer.from(contentTypes(), "utf8") },
    { name: "solution.xml", data: Buffer.from(solutionXml(), "utf8") },
    { name: "customizations.xml", data: Buffer.from(customizationsXml(), "utf8") },
    ...manifest.webResources.map((wr) => ({ name: zipPath(wr), data: readFileSync(join(root, wr.file)) })),
  ];
  const out = join(root, "dist", `${manifest.uniqueName}_${manifest.version.replace(/\./g, "_")}.zip`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, zip(entries));
  return { out, entries };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { out, entries } = build();
  console.log(`Wrote ${out} (${entries.length} files)`);
}
