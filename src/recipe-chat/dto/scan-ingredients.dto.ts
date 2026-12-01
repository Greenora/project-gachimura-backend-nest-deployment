import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class ScanIngredientsDto {
  @ApiProperty({
    description:
      'Base64 인코딩된 이미지 데이터 (완전한 data:image/...;base64,... 문자열 또는 순수 base64 문자열)',
    example:
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  })
  @IsString()
  @IsNotEmpty()
  image: string;

  @ApiProperty({
    description: '응답 언어 (korean 또는 japanese)',
    example: 'korean',
    required: false,
    default: 'korean',
  })
  @IsString()
  @IsOptional()
  lang?: string;
}
