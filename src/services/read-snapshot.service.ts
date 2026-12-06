import type { PoolConnection } from "mysql2/promise";
import pool from "../config/database.js";

/** Consistent multi-query response; no application/owner write lock needed. */
export async function readSnapshot<T>(fn:(db:PoolConnection)=>Promise<T>):Promise<T>{
  const db=await pool.getConnection();
  try{
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    await db.beginTransaction();
    const result=await fn(db);
    await db.commit();
    return result;
  }catch(error){await db.rollback();throw error;}
  finally{db.release();}
}
