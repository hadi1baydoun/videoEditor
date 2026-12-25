#!/usr/bin/env node
/** Offline evidence collection only. Never imports packages, invokes their scripts, or fetches URLs. */
import {constants} from 'node:fs';
import {lstat, mkdir, open, opendir, realpath, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const limits = Object.freeze({lockBytes:32*1024*1024, packageJsonBytes:1024*1024, licenseBytes:4*1024*1024, totalReadBytes:256*1024*1024, packages:20_000, directoryEntries:2000, licenseFilesPerPackage:32});
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const toPortable = value => value.split(path.sep).join('/');
const root = await realpath(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
let readBytes=0;
const licenseName = /^(?:licen[cs]e(?:[._ -].*)?|copying(?:[._ -].*)?|notice(?:[._ -].*)?|copyright(?:[._ -].*)?|unlicen[cs]e(?:[._ -].*)?|third[._ -]party[._ -](?:licen[cs]es?|notices?)(?:[._ -].*)?)$/i;

class InventoryError extends Error { constructor(code,message){super(message);this.code=code;} }
function safeParts(relativePath) {
  if(typeof relativePath!=='string'||!relativePath||path.isAbsolute(relativePath)||relativePath.includes(':')||relativePath.includes('\0'))throw new InventoryError('UNSAFE_PATH','A path is outside the project inventory scope.');
  const parts=relativePath.split(/[\\/]/);if(parts.some(part=>!part||part==='.'||part==='..'))throw new InventoryError('UNSAFE_PATH','A path contains an invalid component.');return parts;
}
async function checkedPath(relativePath,{createParents=false,finalMayBeMissing=false}={}) {
  const parts=safeParts(relativePath);let current=root;
  for(let index=0;index<parts.length;index++){
    current=path.join(current,parts[index]);let info;
    try{info=await lstat(current);}catch(error){if(error.code!=='ENOENT')throw error;if(index===parts.length-1&&finalMayBeMissing)return current;if(createParents&&index<parts.length-1){await mkdir(current);info=await lstat(current);}else throw error;}
    if(info.isSymbolicLink())throw new InventoryError('LINK_PATH_SKIPPED','Symlink and junction paths are not followed.');
    if(index<parts.length-1&&!info.isDirectory())throw new InventoryError('NON_DIRECTORY_PARENT','A package path has a non-directory parent.');
  }
  const canonical=await realpath(current),relative=path.relative(root,canonical);if(canonical!==current||!relative||relative==='..'||relative.startsWith(`..${path.sep}`)||path.isAbsolute(relative))throw new InventoryError('UNSAFE_PATH','The resolved inventory path differs from its project-owned path.');return current;
}
async function readBounded(relativePath,maxBytes) {
  const target=await checkedPath(relativePath),before=await lstat(target);
  if(!before.isFile())throw new InventoryError('NOT_REGULAR_FILE','Only regular metadata and license files are read.');
  if(before.size>maxBytes)throw new InventoryError('FILE_SIZE_LIMIT','An evidence file exceeds its bounded read limit.');
  if(readBytes+before.size>limits.totalReadBytes)throw new InventoryError('TOTAL_READ_LIMIT','The inventory reached its total bounded read budget.');
  const handle=await open(target,constants.O_RDONLY|(process.platform==='win32'?0:(constants.O_NOFOLLOW??0)));
  try{
    const opened=await handle.stat();if(opened.size!==before.size||opened.mtimeMs!==before.mtimeMs||opened.ino!==before.ino||!opened.isFile())throw new InventoryError('FILE_CHANGED_DURING_READ','Evidence changed before reading.');
    const buffer=Buffer.alloc(opened.size);let offset=0;
    while(offset<buffer.length){const {bytesRead}=await handle.read(buffer,offset,buffer.length-offset,offset);if(!bytesRead)break;offset+=bytesRead;}
    const after=await handle.stat();readBytes+=offset;if(offset!==buffer.length||after.size!==opened.size||after.mtimeMs!==opened.mtimeMs)throw new InventoryError('FILE_CHANGED_DURING_READ','Evidence changed while reading.');
    return {bytes:buffer,path:toPortable(relativePath),size:buffer.length,sha256:sha256(buffer)};
  }finally{await handle.close();}
}
async function jsonFile(relativePath,maxBytes) {const file=await readBounded(relativePath,maxBytes);let value;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(file.bytes));}catch{throw new InventoryError('INVALID_JSON','A metadata file is not valid UTF-8 JSON.');}if(!value||typeof value!=='object'||Array.isArray(value))throw new InventoryError('INVALID_JSON','Package metadata must be a JSON object.');return {...file,value};}
function failure(error){return error instanceof InventoryError?error.code:error?.code==='ENOENT'?'NOT_INSTALLED_OR_MISSING':error?.code==='EACCES'||error?.code==='EPERM'?'READ_DENIED':'READ_FAILED';}
function text(value,max=2048){return typeof value==='string'?value.slice(0,max):null;}
function sourceUrl(value) {
  if(typeof value!=='string'||value.length>4096)return {url:null,status:value?'UNSUPPORTED_OR_OVERSIZE':'MISSING'};
  const original=value;let normalized=value.replace(/^git\+/,'');if(/^github:[A-Za-z\d_.-]+\/[A-Za-z\d_.-]+$/.test(normalized))normalized='https://github.com/'+normalized.slice(7);
  try{const url=new URL(normalized);if(!['https:','http:','git:','ssh:'].includes(url.protocol))return {url:null,status:'NON_PUBLIC_OR_UNSUPPORTED_SCHEME'};const redacted=!!(url.username||url.password||url.search||url.hash);url.username='';url.password='';url.search='';url.hash='';return {url:url.href,status:redacted?'CREDENTIAL_QUERY_FRAGMENT_REDACTED':original===url.href?'RECORDED_NOT_FETCHED':'NORMALIZED_NOT_FETCHED'};}catch{return {url:null,status:'UNPARSED_NOT_FETCHED'};}
}
function licenseDeclaration(value) {
  if(typeof value==='string')return {expression:text(value,1000),legacy:[]};
  const list=Array.isArray(value)?value:[value];return {expression:null,legacy:list.filter(item=>item&&typeof item==='object').slice(0,20).map(item=>({type:text(item.type,1000),url:sourceUrl(item.url)}))};
}
function hasDeclaration(value){return !!value.expression||value.legacy.some(item=>item.type);}
function inferredName(location){return location.split('node_modules/').at(-1);}
function locationAllowed(location){return /^(?:node_modules\/(?:@[A-Za-z\d_.-]+\/)?[A-Za-z\d_.-]+)(?:\/node_modules\/(?:@[A-Za-z\d_.-]+\/)?[A-Za-z\d_.-]+)*$/.test(location)&&!location.split('/').some(part=>part==='.'||part==='..');}
function applies(values,current){if(!Array.isArray(values)||!values.length)return true;const entries=values.filter(value=>typeof value==='string');if(entries.includes('!'+current))return false;const positive=entries.filter(value=>!value.startsWith('!'));return !positive.length||positive.includes(current)||positive.includes('any');}
function requestedByRoot(location,manifest){if(!locationAllowed(location)||location.slice('node_modules/'.length).includes('/node_modules/'))return [];const name=inferredName(location);return ['dependencies','devDependencies','optionalDependencies','peerDependencies'].flatMap(kind=>typeof manifest[kind]?.[name]==='string'?[{kind,requested:manifest[kind][name]}]:[]);}

/** An optional leaf can have no OS/CPU declaration of its own yet belong only to a skipped platform branch. */
function classifyAbsentOptionalBranches(entries,records) {
  const byLocation=new Map(entries.map(entry=>[entry.location,entry])),incoming=new Map(entries.map(entry=>[entry.location,[]]));
  const resolve=(location,name)=>{let current=location;while(current){const candidate=current+'/node_modules/'+name;if(byLocation.has(candidate))return candidate;const boundary=current.lastIndexOf('/node_modules/');current=boundary<0?'':current.slice(0,boundary);}const rootLocation='node_modules/'+name;return byLocation.has(rootLocation)?rootLocation:null;};
  for(const [location,record]of records)for(const kind of ['dependencies','optionalDependencies','peerDependencies'])for(const name of Object.keys(record[kind]??{})){const target=resolve(location,name);if(target)incoming.get(target).push({location,kind});}
  const expected=new Set(entries.filter(entry=>entry.flags.includes('OPTIONAL_OTHER_PLATFORM_NOT_INSTALLED')).map(entry=>entry.location));
  for(let pass=0;pass<64;pass++){let changed=false;for(const entry of entries){if(entry.installed||!entry.optional||entry.rootRequests.length||expected.has(entry.location))continue;const parents=incoming.get(entry.location);if(parents.length&&parents.every(parent=>expected.has(parent.location))){expected.add(entry.location);entry.flags=entry.flags.filter(flag=>flag!=='INSTALLED_METADATA_MISSING');entry.flags.push('OPTIONAL_UNREACHABLE_PLATFORM_BRANCH_NOT_INSTALLED');entry.absenceEvidence={status:'ONLY_LOCK_PARENTS_ARE_SKIPPED_PLATFORM_BRANCHES',parents};changed=true;}}if(!changed)break;}
}

async function embeddedNotices(location,names,entry) {
  const candidates=names.filter(name=>/^readme(?:\.(?:md|markdown|txt|rst))?$/i.test(name)).sort();
  if(candidates.length>3)entry.flags.push('README_NOTICE_SCAN_LIMIT');
  for(const name of candidates.slice(0,3))try{
    const file=await readBounded(location+'/'+name,limits.packageJsonBytes),body=new TextDecoder('utf-8',{fatal:true}).decode(file.bytes),heading=/^#{1,6}\s+licen[cs]e(?:\s+and\s+copyright)?\s*#*\s*$/im.exec(body);
    if(!heading)continue;const remainder=body.slice(heading.index+heading[0].length),end=remainder.search(/^#{1,6}\s+/m),section=heading[0]+(end<0?remainder:remainder.slice(0,end));
    const textCandidate=/(?:permission is hereby granted|redistribution and use in source and binary forms)/i.test(section)&&/(?:provided[^\r\n]{0,120}as is|without warranty|disclaimed)/i.test(section);
    entry.embeddedLicenseEvidence.push({path:file.path,bytes:file.size,sha256:file.sha256,sectionSha256:sha256(section),headingLine:body.slice(0,heading.index).split('\n').length,status:textCandidate?'LICENSE_TEXT_CANDIDATE_REQUIRES_REVIEW':'LICENSE_SECTION_REFERENCE_ONLY',legalApproval:'NOT_GRANTED'});
  }catch(error){entry.flags.push('README_NOTICE_'+failure(error));}
}

async function inspectPackage(location,locked,manifest) {
  const flags=[],lockedLicense=licenseDeclaration(locked.license),declaredSource=sourceUrl(locked.resolved),name=text(locked.name,300)??inferredName(location);
  const entry={location,name,lockedVersion:typeof locked.version==='string'?locked.version:null,lockSource:declaredSource,lockIntegrity:text(locked.integrity,4096),lockLicense:lockedLicense,optional:locked.optional===true||locked.devOptional===true,developmentOnly:locked.dev===true,workspaceLink:locked.link===true,platform:{os:Array.isArray(locked.os)?locked.os:[],cpu:Array.isArray(locked.cpu)?locked.cpu:[],libc:Array.isArray(locked.libc)?locked.libc:[],applicableToThisRuntime:applies(locked.os,process.platform)&&applies(locked.cpu,process.arch),libcEvaluated:false},rootRequests:requestedByRoot(location,manifest),installed:null,licenseFiles:[],embeddedLicenseEvidence:[],missing:{installedMetadata:true,licenseDeclaration:!hasDeclaration(lockedLicense),licenseFile:true,licenseTextEvidence:true,resolvedSource:!declaredSource.url,archiveIntegrity:typeof locked.integrity!=='string'||!locked.integrity},flags};
  if(!entry.lockedVersion)flags.push('LOCK_VERSION_MISSING');if(!entry.lockIntegrity)flags.push('LOCK_ARCHIVE_INTEGRITY_MISSING');if(!locationAllowed(location)||entry.workspaceLink){flags.push(entry.workspaceLink?'WORKSPACE_LINK_NOT_FOLLOWED':'UNSUPPORTED_LOCK_LOCATION');return entry;}
  let metadata;
  try{metadata=await jsonFile(location+'/package.json',limits.packageJsonBytes);}catch(error){const code=failure(error);flags.push(code==='NOT_INSTALLED_OR_MISSING'?(entry.optional&&!entry.platform.applicableToThisRuntime?'OPTIONAL_OTHER_PLATFORM_NOT_INSTALLED':'INSTALLED_METADATA_MISSING'):code);return entry;}
  const installed=metadata.value,installedLicense=licenseDeclaration(installed.license??installed.licenses),repository=typeof installed.repository==='string'?installed.repository:installed.repository?.url;
  entry.installed={name:text(installed.name,300),version:typeof installed.version==='string'?installed.version:null,packageJson:{path:metadata.path,sha256:metadata.sha256,bytes:metadata.size},license:installedLicense,repository:sourceUrl(repository),homepage:sourceUrl(installed.homepage),installScriptPresent:locked.hasInstallScript===true||['preinstall','install','postinstall'].some(key=>typeof installed.scripts?.[key]==='string'),packageCodeExecuted:false};
  entry.missing.installedMetadata=false;entry.missing.licenseDeclaration=!hasDeclaration(installedLicense)&&!hasDeclaration(lockedLicense);
  if(installed.version!==locked.version)flags.push('INSTALLED_VERSION_DIFFERS_FROM_LOCK');if(locked.name&&installed.name!==locked.name)flags.push('INSTALLED_NAME_DIFFERS_FROM_LOCK');if(installed.license!==undefined&&locked.license!==undefined&&JSON.stringify(installedLicense)!==JSON.stringify(lockedLicense))flags.push('LICENSE_DECLARATION_DIFFERS_FROM_LOCK');
  const candidateFiles=new Set(),rootNames=[];
  try{
    const names=[],directory=await opendir(await checkedPath(location));
    for await(const item of directory){if(names.length>=limits.directoryEntries){flags.push('PACKAGE_DIRECTORY_SCAN_LIMIT');break;}names.push(item);}
    for(const item of names.sort((a,b)=>a.name.localeCompare(b.name))){rootNames.push(item.name);if(licenseName.test(item.name))candidateFiles.add(item.name);}
  }catch(error){flags.push(failure(error));}
  for(const expression of [lockedLicense.expression,installedLicense.expression]){const declared=expression?.match(/^SEE LICEN[CS]E IN (.{1,500})$/i)?.[1];if(declared){try{const parts=safeParts(declared);if(licenseName.test(parts.at(-1)))candidateFiles.add(parts.join('/'));else flags.push('DECLARED_LICENSE_PATH_NOT_RECOGNIZED');}catch{flags.push('DECLARED_LICENSE_PATH_UNSAFE');}}}
  const candidates=[...candidateFiles].sort();if(candidates.length>limits.licenseFilesPerPackage)flags.push('LICENSE_FILE_COUNT_LIMIT');
  for(const filename of candidates.slice(0,limits.licenseFilesPerPackage)){
    const relativePath=location+'/'+filename;try{const file=await readBounded(relativePath,limits.licenseBytes);entry.licenseFiles.push({path:file.path,bytes:file.size,sha256:file.sha256,status:'LOCAL_BYTES_HASHED'});}catch(error){entry.licenseFiles.push({path:relativePath,bytes:null,sha256:null,status:failure(error)});}
  }
  entry.missing.licenseFile=!entry.licenseFiles.some(file=>file.status==='LOCAL_BYTES_HASHED');
  if(entry.missing.licenseFile)await embeddedNotices(location,rootNames,entry);
  entry.missing.licenseTextEvidence=entry.missing.licenseFile&&!entry.embeddedLicenseEvidence.some(file=>file.status==='LICENSE_TEXT_CANDIDATE_REQUIRES_REVIEW');
  if(entry.embeddedLicenseEvidence.some(file=>file.status==='LICENSE_TEXT_CANDIDATE_REQUIRES_REVIEW'))flags.push('EMBEDDED_LICENSE_TEXT_CANDIDATE_REQUIRES_REVIEW');
  if(entry.missing.licenseFile)flags.push('STANDALONE_LICENSE_FILE_NOT_LOCATED');if(entry.missing.licenseTextEvidence)flags.push('LICENSE_TEXT_NOT_LOCATED');if(entry.missing.licenseDeclaration)flags.push('LICENSE_DECLARATION_MISSING');if(entry.licenseFiles.some(file=>file.status!=='LOCAL_BYTES_HASHED'))flags.push('LICENSE_FILE_UNREADABLE_OR_SKIPPED');
  if(/(?:^|\/)remotion(?:$|\/)|^@remotion\//.test(name))flags.push('REMOTION_COMMERCIAL_ELIGIBILITY_REQUIRES_SEPARATE_REVIEW');
  if([lockedLicense.expression,installedLicense.expression].some(value=>value&&/^SEE LICEN[CS]E IN\b/i.test(value)))flags.push('CUSTOM_OR_FILE_REFERENCED_LICENSE_REQUIRES_REVIEW');
  return entry;
}

function markdown(report,jsonName){
  const s=report.summary;return `# Local dependency and license evidence

Generated: ${report.generatedAt}. Exact lockfile SHA-256: \`${report.inputs.lockfile.sha256}\`.

Read ${s.lockedPackageLocations} locked package locations; ${s.installedMetadataRead} installed metadata files were available. ${s.absentOptionalOtherPlatform} absent optional entries target another OS/CPU; ${s.absentOptionalPlatformBranchDependencies} additional absent optional entries depend exclusively on those skipped branches. Their lockfile ancestry is recorded. ${s.otherMissingInstalledMetadata} other installed metadata files are missing; ${s.installedVersionMismatches} installed versions differ from the lockfile.

${s.installedWithoutLicenseFile} installed packages lack a recognized standalone license/notice file. Of those, ${s.installedWithEmbeddedLicenseCandidates} have a README license-text candidate requiring review, and ${s.installedWithLicenseReferenceOnly} have a reference-only license section. ${s.installedWithoutLicenseTextEvidence} installed packages still lack located license-text evidence. Missing declarations total ${s.licenseDeclarationMissing}: ${s.installedLicenseDeclarationMissing} installed and ${s.absentOptionalLicenseDeclarationMissing} absent optional platform entries.

The machine-readable evidence is in [${jsonName}](${jsonName}). It records exact versions, source declarations, lockfile archive integrity values, package.json and notice hashes, embedded-section hashes and lines, and explicit missing/limited-read flags. Source URLs and license declarations are untrusted package metadata. No URL was fetched, no package was imported, and no lifecycle/install script ran. Credentials, queries and fragments are removed from source URLs.

This is an evidence inventory, not a legal approval or an audit of every installed executable byte. Archive integrity is recorded, not recomputed against installed code. A README text candidate is only a lexical signal for human review; a link alone is not license text. Neither a matching license name nor another package's notice establishes applicability. Unlocated or embedded notices outside this bounded scan may require separate inspection.

Remotion's applicable organization/commercial terms, the exact FFmpeg/ffprobe build and configure flags, fonts and their redistribution/embedding rights, browser distribution terms, licensed music/media, and owner commercial eligibility require separate review. An SPDX-looking declaration or successful inventory must never unlock a release gate. No purchase or owner approval is performed.

Inventory completeness: **${report.completeness}**. Execution outcome: **${report.executionStatus}**. Commercial/legal approval: **NOT_GRANTED**.
`;
}

async function main(){
  const args=process.argv.slice(2);if(args.length===1&&['--help','-h'].includes(args[0])){process.stdout.write('Usage: node scripts/license-inventory.mjs [--out evidence/<run-id>/dependency-license-inventory.json]\nOffline metadata/license-file inventory. Writes new JSON and Markdown files only; existing output files are never overwritten.\n');return;}
  let output=`evidence/license-inventory-${new Date().toISOString().replaceAll(':','-').replaceAll('.','-')}/dependency-license-inventory.json`;
  if(args.length){if(args.length!==2||args[0]!=='--out')throw new InventoryError('ARGUMENTS_INVALID','Use --out with one project evidence JSON path.');output=args[1].replaceAll('\\','/');}
  const parts=safeParts(output);if(parts[0]!=='evidence'||parts.length<3||!output.endsWith('.json'))throw new InventoryError('OUTPUT_SCOPE_INVALID','Output must be a new .json file beneath evidence/<run-id>/ in this checkout.');
  const lock=await jsonFile('package-lock.json',limits.lockBytes),manifest=await jsonFile('package.json',limits.packageJsonBytes),script=await readBounded('scripts/license-inventory.mjs',limits.packageJsonBytes);
  if(![2,3].includes(lock.value.lockfileVersion)||!lock.value.packages||typeof lock.value.packages!=='object'||Array.isArray(lock.value.packages))throw new InventoryError('LOCKFILE_UNSUPPORTED','An npm lockfile v2/v3 packages map is required.');
  const locked=Object.entries(lock.value.packages).filter(([location])=>location!=='').sort(([a],[b])=>a.localeCompare(b));if(locked.length>limits.packages)throw new InventoryError('PACKAGE_COUNT_LIMIT','The lockfile exceeds the bounded package count.');
  const entries=[];for(const[location,record]of locked){if(!record||typeof record!=='object'||Array.isArray(record))throw new InventoryError('LOCK_RECORD_INVALID','A lockfile package record is not an object.');entries.push(await inspectPackage(location,record,manifest.value));}
  classifyAbsentOptionalBranches(entries,locked);
  const byNameVersion=new Map();for(const entry of entries){const key=JSON.stringify([entry.name,entry.lockedVersion]);if(!byNameVersion.has(key))byNameVersion.set(key,{name:entry.name,version:entry.lockedVersion,locations:[]});byNameVersion.get(key).locations.push(entry.location);}
  const expectedAbsence=entry=>entry.flags.includes('OPTIONAL_OTHER_PLATFORM_NOT_INSTALLED')||entry.flags.includes('OPTIONAL_UNREACHABLE_PLATFORM_BRANCH_NOT_INSTALLED');
  const summary={lockedPackageLocations:entries.length,distinctNameVersions:byNameVersion.size,installedMetadataRead:entries.filter(entry=>entry.installed).length,absentOptionalOtherPlatform:entries.filter(entry=>entry.flags.includes('OPTIONAL_OTHER_PLATFORM_NOT_INSTALLED')).length,absentOptionalPlatformBranchDependencies:entries.filter(entry=>entry.flags.includes('OPTIONAL_UNREACHABLE_PLATFORM_BRANCH_NOT_INSTALLED')).length,otherMissingInstalledMetadata:entries.filter(entry=>!entry.installed&&!expectedAbsence(entry)).length,installedVersionMismatches:entries.filter(entry=>entry.flags.includes('INSTALLED_VERSION_DIFFERS_FROM_LOCK')).length,installedWithoutLicenseFile:entries.filter(entry=>entry.installed&&entry.missing.licenseFile).length,installedWithEmbeddedLicenseCandidates:entries.filter(entry=>entry.installed&&entry.embeddedLicenseEvidence.some(file=>file.status==='LICENSE_TEXT_CANDIDATE_REQUIRES_REVIEW')).length,installedWithLicenseReferenceOnly:entries.filter(entry=>entry.installed&&entry.missing.licenseTextEvidence&&entry.embeddedLicenseEvidence.length).length,installedWithoutLicenseTextEvidence:entries.filter(entry=>entry.installed&&entry.missing.licenseTextEvidence).length,licenseDeclarationMissing:entries.filter(entry=>entry.missing.licenseDeclaration).length,installedLicenseDeclarationMissing:entries.filter(entry=>entry.installed&&entry.missing.licenseDeclaration).length,absentOptionalLicenseDeclarationMissing:entries.filter(entry=>!entry.installed&&expectedAbsence(entry)&&entry.missing.licenseDeclaration).length,locationsWithFlags:entries.filter(entry=>entry.flags.length).length,licenseFilesHashed:entries.reduce((total,entry)=>total+entry.licenseFiles.filter(file=>file.status==='LOCAL_BYTES_HASHED').length,0),bytesRead:readBytes};
  const incomplete=entries.some(entry=>entry.flags.some(flag=>/LIMIT|SKIPPED|UNSUPPORTED|READ_FAILED|READ_DENIED|CHANGED_DURING_READ|INVALID_JSON|NON_DIRECTORY|UNSAFE_PATH/.test(flag))||entry.licenseFiles.some(file=>file.status!=='LOCAL_BYTES_HASHED'));
  const report={schemaVersion:'1.1',evidenceClass:'LOCAL_DEPENDENCY_METADATA',generatedAt:new Date().toISOString(),executionStatus:'INVENTORY_WRITTEN',completeness:incomplete?'BOUNDED_SCAN_WITH_GAPS':'LOCK_LOCATIONS_ENUMERATED',legalApproval:'NOT_GRANTED',networkAccess:false,packageCodeExecuted:false,lifecycleScriptsExecuted:false,archiveIntegrityVerified:false,installedTreeIntegrityVerified:false,runtime:{node:process.version,platform:process.platform,architecture:process.arch},limits,inputs:{lockfile:{path:'package-lock.json',sha256:lock.sha256,bytes:lock.size,lockfileVersion:lock.value.lockfileVersion},packageJson:{path:'package.json',sha256:manifest.sha256,bytes:manifest.size},script:{path:'scripts/license-inventory.mjs',sha256:script.sha256}},summary,entryEvidenceSha256:sha256(JSON.stringify(entries)),distinctPackages:[...byNameVersion.values()],packages:entries,separateReviews:['Remotion organization/use eligibility and applicable license','Exact FFmpeg/ffprobe binary build, configure flags and codec obligations','Installed fonts: use, redistribution and embedding rights','Browser/runtime distribution terms','Owner/media/music commercial rights and release approvals'],limitations:['Lock archive integrity is recorded, not recomputed against installed package bytes.','Only the lockfile packages map is enumerated; unlisted/extraneous installed packages are outside this inventory.','License declarations are metadata, not legal conclusions.','Recognized package-root notices, safe SEE LICENSE IN targets, and bounded README license-section candidates are hashed; candidates are not legal approval.','OS/CPU compatibility is reported; libc and account/license eligibility are not inferred.','Missing, unreadable and bounded-scan flags require review; there is no automatic license allowlist.']};
  // Confirm source inputs stayed unchanged over the scan. Never declare an internally stale inventory.
  if((await readBounded('package-lock.json',limits.lockBytes)).sha256!==lock.sha256||(await readBounded('package.json',limits.packageJsonBytes)).sha256!==manifest.sha256)throw new InventoryError('INPUT_CHANGED','The package manifest or lockfile changed during collection. Rerun after dependency work finishes.');
  summary.bytesRead=readBytes;
  const jsonPath=await checkedPath(output,{createParents:true,finalMayBeMissing:true}),note=output.slice(0,-5)+'.md',notePath=await checkedPath(note,{createParents:true,finalMayBeMissing:true});
  await writeFile(jsonPath,JSON.stringify(report,null,2)+'\n',{flag:'wx'});await writeFile(notePath,markdown(report,path.basename(output)),{flag:'wx'});
  process.stdout.write(JSON.stringify({status:report.executionStatus,completeness:report.completeness,legalApproval:report.legalApproval,json:toPortable(path.relative(root,jsonPath)),note:toPortable(path.relative(root,notePath)),...summary})+'\n');
  if(summary.installedVersionMismatches||summary.otherMissingInstalledMetadata||incomplete)process.exitCode=2;
}
main().catch(error=>{process.stderr.write(JSON.stringify({status:'INVENTORY_FAILED',code:failure(error),message:error instanceof InventoryError?error.message:'A bounded local file operation failed. No package code was executed or network request made.'})+'\n');process.exitCode=1;});
