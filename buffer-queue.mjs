import {readFile, stat} from "node:fs/promises";
import {basename, extname} from "node:path";
import {parseArgs} from "node:util";

const {values} = parseArgs({options:{
  video:{type:"string"}, caption:{type:"string"}, channel:{type:"string"},
  "dry-run":{type:"boolean"}
}});
const {video, caption, channel} = values;
if (!video || !caption || !["instagram","tiktok"].includes(channel)) {
  throw new Error("Use --video PATH --caption PATH --channel instagram|tiktok [--dry-run]");
}
const file = await stat(video);
const text = (await readFile(caption,"utf8")).trim();
if (!file.isFile() || !file.size || file.size > 100*1024*1024 ||
    ![".mp4",".mov",".webm"].includes(extname(video).toLowerCase()) || !text) {
  throw new Error("Use a nonempty video up to 100 MiB and a nonempty caption file.");
}
const {BUFFER_API_KEY:key, BUFFER_ORGANIZATION_ID:organization,
  BUFFER_INSTAGRAM_CHANNEL_ID:instagram, BUFFER_TIKTOK_CHANNEL_ID:tiktok} = process.env;
const channelId = channel === "instagram" ? instagram : tiktok;
if (values["dry-run"]) {
  console.log(JSON.stringify({channel, file:basename(video), bytes:file.size, caption:text,
    configured:Boolean(key && organization && channelId)},null,2));
} else {
  if (!key || !organization || !channelId) throw new Error("Set the Buffer key, organization and channel ID in your environment.");
  const auth = {Authorization:"Bearer "+key};
  const encode = value=>Buffer.from(value).toString("base64");
  const upload = await fetch("https://uploads.buffer.com/uploads",{
    method:"POST",redirect:"error",signal:AbortSignal.timeout(120000),
    headers:{...auth,"Tus-Resumable":"1.0.0","Content-Type":"application/offset+octet-stream",
      "Upload-Length":String(file.size),
      "Upload-Metadata":"filename "+encode(basename(video))+",organizationId "+encode(organization)},
    body:await readFile(video)
  });
  const asset = await upload.json().catch(()=>null);
  if (upload.status!==201 || asset?.status!=="ready" || asset?.type!=="video" || !asset?.id) {
    throw new Error("Buffer did not return a ready video asset (HTTP "+upload.status+").");
  }
  const query = `mutation QueueVideo($input: CreatePostInput!) {
    createPost(input:$input) {
      ... on PostActionSuccess { post { id dueAt } }
      ... on MutationError { message }
    }
  }`;
  const input = {text,channelId,schedulingType:"automatic",mode:"addToQueue",
    assets:[{video:{id:asset.id}}]};
  if(channel==="instagram") input.metadata={instagram:{type:"reel",shouldShareToFeed:true}};
  try {
    const response=await fetch("https://api.buffer.com",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(30000),
      headers:{...auth,"Content-Type":"application/json"},body:JSON.stringify({query,variables:{input}})
    });
    const result=await response.json();
    const post=result.data?.createPost?.post;
    if(!response.ok || !post?.id) {
      throw new Error(result.data?.createPost?.message || result.errors?.[0]?.message || "No post ID returned.");
    }
    console.log(JSON.stringify(post,null,2));
  } catch(error) {
    throw new Error("Queue request did not confirm success. Check the Buffer queue before retrying. "+error.message);
  }
}
