import { IsOptional, IsString } from "class-validator";

export class ImportHotelsDto {
  @IsOptional()
  @IsString()
  replaceExisting?: string;
}
