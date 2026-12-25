import { DatabaseSync } from 'node:sqlite';
// This small adapter uses the SQLite engine shipped with the pinned Node 24 lane.
// Keep the experimental Node API isolated here; persisted SQLite format is standard.
export class Database extends DatabaseSync {
 private savepoint=0;
 pragma(value:string){this.exec(`PRAGMA ${value}`);}
 transaction<T>(fn:()=>T):()=>T{return()=>{
  const name=`avf_tx_${++this.savepoint}`;this.exec(`SAVEPOINT ${name}`);
  try{const result=fn();this.exec(`RELEASE SAVEPOINT ${name}`);return result;}
  catch(error){this.exec(`ROLLBACK TO SAVEPOINT ${name}`);this.exec(`RELEASE SAVEPOINT ${name}`);throw error;}
 };}
}
