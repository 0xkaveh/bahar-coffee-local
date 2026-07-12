"use client";
import {isValidJalaaliDate,toGregorian,toJalaali} from "jalaali-js";
const latin=(s:string)=>s.replace(/[۰-۹]/g,d=>String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/[٠-٩]/g,d=>String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
const pad=(n:number)=>String(n).padStart(2,"0");
export const toFaDate=(iso:string)=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(iso||""))return iso||"";const [y,m,d]=iso.split("-").map(Number),j=toJalaali(y,m,d);return `${j.jy}/${pad(j.jm)}/${pad(j.jd)}`.replace(/\d/g,n=>"۰۱۲۳۴۵۶۷۸۹"[+n])};
export default function JalaliDateInput({value,onChange,label}:{value:string;onChange:(iso:string)=>void;label:string}){return <label>{label}<input required inputMode="numeric" placeholder="۱۴۰۵/۰۴/۲۱" value={toFaDate(value)} onChange={e=>{const raw=e.target.value,s=latin(raw).replace(/-/g,"/"),p=s.split("/").map(Number);if(p.length===3&&isValidJalaaliDate(p[0],p[1],p[2])){const g=toGregorian(p[0],p[1],p[2]);onChange(`${g.gy}-${pad(g.gm)}-${pad(g.gd)}`)}else onChange(raw)}}/></label>}
