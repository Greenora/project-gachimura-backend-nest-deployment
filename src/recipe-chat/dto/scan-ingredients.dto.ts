import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class ScanIngredientsDto {
  @ApiProperty({
    description: 'Base64 인코딩된 이미지 데이터 (data:image/...;base64,... 또는 순수 base64)',
    example: 'data:image/jpeg;base64,/9j/4AAQSkZJRg...',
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
