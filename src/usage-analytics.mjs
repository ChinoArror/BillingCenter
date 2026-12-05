import {apiError,noStore} from './account-session.mjs';
import {storageIdentifier} from '../packages/shared-types/src/storage.ts';

const aiAggregate=`SUM(requests) AS requests,SUM(succeeded) AS succeeded,SUM(failed) AS failed,SUM(unknown) AS unknown,
  SUM(input_tokens) AS input_tokens,SUM(output_tokens) AS output_tokens,SUM(cached_tokens) AS cached_tokens,
  SUM(thinking_tokens) AS thinking_tokens,SUM(total_tokens) AS total_tokens,SUM(billed_units) AS billed_units`;

export function recordAiUsage(db, app, user, operation, model, status, usage, billed) {
  return db.prepare(`INSERT INTO ai_usage_facts (app_id,user_uuid,operation_id,model_code,recorded_at,result,
    input_tokens,output_tokens,cached_tokens,thinking_tokens,total_tokens,billed_units)
    VALUES (?,?,?,?,unixepoch(),?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`)
    .bind(app,user,operation,model,status,usage?.input??null,usage?.output??null,usage?.cached??null,
      usage?.thinking??null,usage?.total??null,billed??null).run();
}

export async function usageAnalytics(env, value) {
  const {app_id:app,kind,user=null,model=null,from,to}=value??{};
  const now=Math.floor(Date.now()/1000);
  if (!storageIdentifier.test(app??'') || !['ai','storage'].includes(kind)
      || user!==null && !storageIdentifier.test(user) || model!==null && !storageIdentifier.test(model)
      || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from<0 || to>now+86400
      || to<=from || to-from>93*86400) return apiError('invalid_usage_range',400);
  const period=to-from<=48*3600?3600:86400;
  const db=env.DB;
  const start=await db.prepare('SELECT started_at FROM usage_analytics_start WHERE singleton=1').first();
  const effectiveFrom=Math.floor(Math.max(from,start.started_at)/3600)*3600;
  const rangeStart=Math.floor(effectiveFrom/period)*period;
  const pointTime=point=>Math.max(point.at,start.started_at);
  if (kind==='ai') {
    const conditions='app_id=? AND bucket>=? AND bucket<? AND (? IS NULL OR user_uuid=?) AND (? IS NULL OR model_code=?)';
    const scope=[app,effectiveFrom,to,user,user,model,model];
    const [stats,points,users,models]=await Promise.all([
      db.prepare(`SELECT ${aiAggregate} FROM ai_usage_hours WHERE ${conditions}`).bind(...scope).first(),
      db.prepare(`SELECT (bucket/?)*? AS at,${aiAggregate} FROM ai_usage_hours WHERE ${conditions} GROUP BY at ORDER BY at`)
        .bind(period,period,...scope).all(),
      db.prepare(`SELECT user_uuid AS id,${aiAggregate} FROM ai_usage_hours WHERE ${conditions}
        GROUP BY user_uuid ORDER BY requests DESC,user_uuid LIMIT 50`).bind(...scope).all(),
      db.prepare(`SELECT model_code AS id,${aiAggregate} FROM ai_usage_hours WHERE ${conditions}
        GROUP BY model_code ORDER BY requests DESC,model_code LIMIT 50`).bind(...scope).all(),
    ]);
    return Response.json({kind,started_at:start.started_at,period,stats,points:points.results.map(point=>({...point,at:pointTime(point)})),
      users:users.results,models:models.results},{headers:noStore});
  }
  const [current,baseline,changes,users]=await Promise.all([
    db.prepare(`SELECT SUM(bytes) AS used,COUNT(*) AS objects FROM storage_allocation_projection
      WHERE app_id=? AND bytes>0 AND (? IS NULL OR user_uuid=?)`).bind(app,user,user).first(),
    db.prepare(`SELECT COALESCE((SELECT SUM(bytes) FROM storage_usage_baseline WHERE app_id=? AND (? IS NULL OR user_uuid=?)),0)
      + COALESCE((SELECT SUM(delta_bytes) FROM storage_usage_hours WHERE app_id=? AND bucket<? AND (? IS NULL OR user_uuid=?)),0) AS bytes`)
      .bind(app,user,user,app,effectiveFrom,user,user).first(),
    db.prepare(`SELECT (bucket/?)*? AS at,SUM(uploaded_bytes) AS uploaded,SUM(released_bytes) AS released,SUM(delta_bytes) AS delta
      FROM storage_usage_hours WHERE app_id=? AND bucket>=? AND bucket<? AND (? IS NULL OR user_uuid=?) GROUP BY at ORDER BY at`)
      .bind(period,period,app,effectiveFrom,to,user,user).all(),
    db.prepare(`SELECT user_uuid AS id,SUM(bytes) AS used,COUNT(*) AS objects FROM storage_allocation_projection
      WHERE app_id=? AND bytes>0 AND (? IS NULL OR user_uuid=?) GROUP BY user_uuid ORDER BY used DESC,user_uuid LIMIT 50`)
      .bind(app,user,user).all(),
  ]);
  let used=baseline.bytes;
  const points=changes.results.map(point=>({at:pointTime(point),used:used+=point.delta,uploaded:point.uploaded,released:point.released}));
  const firstAt=Math.max(start.started_at,rangeStart);
  if ((!points.length || points[0].at>firstAt) && to>firstAt) {
    points.unshift({at:firstAt,used:baseline.bytes,uploaded:0,released:0});
  }
  return Response.json({kind,started_at:start.started_at,period,stats:{used:current.used??0,objects:current.objects,
    uploaded:points.reduce((sum,row)=>sum+row.uploaded,0),released:points.reduce((sum,row)=>sum+row.released,0),
    reserved:null,available:null},points,users:users.results,models:[],physical:'not_observed'},{headers:noStore});
}
