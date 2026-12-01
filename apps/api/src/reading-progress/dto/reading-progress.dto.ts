import { IsBoolean, IsNumber, IsUUID, Max, Min } from 'class-validator';

export class SetChapterProgressDto {
  @IsBoolean({ message: 'isRead must be true or false.' })
  isRead: boolean;
}

export class SavePositionDto {
  @IsUUID()
  chapterId: string;

  /** How far through the section, from 0 to 1. */
  @IsNumber()
  @Min(0)
  @Max(1)
  fraction: number;
}
