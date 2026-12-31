import { expect, test } from "vitest";
import { difference, profiles } from "../src/ui/profiles";
import { default_parameters, generate } from "../src/core/generate";
import { crop_to_content } from "../src/core/image_volume";
import { sample_heart } from "../src/core/samples";

test.each(["relief","mosaic","standing"] as const)("a %s picture compares against its visible pixels in the correct direction",image_mode=>{
  const image=sample_heart();
  const {model}=generate({type:"image",image},{...default_parameters,image_mode,remove_background:false,target_pieces:420});
  const [a,b]=profiles([{type:"image",image:crop_to_content(image),standing:image_mode==="standing"},{type:"model",model}],"picture",180);
  const comparison=difference(a,b);
  expect(comparison.intersection).toBeGreaterThan(0.4*a.rgb.length);
  expect(comparison.outline).toBeGreaterThan(0.90);
  expect(difference(a,a).outline).toBe(1);
  expect(difference(b,b).colour).toBe(1);
  expect(comparison.extra).toBe(difference(b,a).missing);
});

test("asymmetric image colors stay upright with transparent pixels omitted",()=>{
  const image = {width:2,height:2,data:new Uint8ClampedArray([255,0,0,255, 0,255,0,255, 0,0,255,255, 0,0,0,0])};
  for(const standing of [true,false]){
    const [{rgb,width,height}]=profiles([{type:"image",image,standing}],"picture",64);
    const sample=(x:number,y:number)=>rgb[Math.floor(x*width)+Math.floor(y*height)*width];
    expect(sample(.25,.25)).toBe(0xff0000);
    expect(sample(.75,.25)).toBe(0x00ff00);
    expect(sample(.25,.75)).toBe(0x0000ff);
    expect(sample(.75,.75)).toBeLessThan(0);
  }
});
