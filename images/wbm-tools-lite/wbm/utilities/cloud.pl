#!/usr/bin/perl

#######################################################################
#
#       All code contained within this document is for viewing only and it is an
#      intellectual property of the copyright holder.
#      Any partial or complete reproduction, redistribution or modification
#      without approval of the authors is strictly prohibited.
#      C University of New Hampshire and Water Systems Analysis Group 2008-2026
#
########################################################################

#######################################################################
#
#	This perl code to stream data from local WSAG data repository.
#
#	Written by Dr. A. Prusevich (alex.proussevitch@unh.edu)
#
#	September, 2020
#		Last Modified-
#
#	Version:	26.9.0
#
#######################################################################

use strict;
use CGI qw/header param/;
use File::Basename;
use File::Path;
use File::Temp;
use Geo::GDAL::FFI;
use Storable qw/dclone/;
use warnings;				### WSAG UNH module set
use RIMS qw(set_default read_attrib ts_name crs_to_Obj get_ref_file rims_cloud);
use RIMS::WBM qw(read_init get_extent);
use RIMS::DataSet;

	### Error reporting block
our $err_flag = set_default(scalar(param('err_log')), 'no');		## Error reporting flag (input)
BEGIN {
    $SIG{__WARN__} = sub {		### Note: This supresses all warnings
	my $msg = shift;
#	report_err($msg,$err_flag);
    };

    $SIG{__DIE__} = sub {
	my $msg = shift;
	return if $^S; # Ignore inside eval
	report_err($msg,$err_flag);
	die $msg;
    };
}
	### Input block
my $dataID	= set_default(scalar(param('dataID' )), '');		## Dataset ID
my $cloudID	= set_default(scalar(param('cloudID')), 'M001');		## DB containing the ID
my $date	= set_default(scalar(param('date'   )), '');		## DB containing the ID
my $format	= set_default(scalar(param('format' )), 'cog');		## File format

die "Unknown requested format \"$format\" in cloud.pl...\n"
	unless grep m/^$format$/i, qw(cog orig init cog_init json);

my $cld_table	= $RIMS::PATH->{cloud_file};
my $file_out	= join('_', $dataID,$cloudID,$date,$format).'.tif';
my $tmp_file	= tmp_file();
my $original	= $format =~ m/^orig/i;
map $_=~s/\.xml$//,	 $err_flag,$dataID,$cloudID,$date,$format;	# Cleanup after Geo::GDAL::FFI::Open() this link (?)
map $_=~s/\/_all_dbs$//, $err_flag,$dataID,$cloudID,$date,$format;	# Cleanup after Geo::GDAL::FFI::Open() this link (?)

	### Check permissions
my %cloud	= read_attrib($cld_table, $cloudID, 'cloudID');
my $ip_address	= $ENV{'REMOTE_ADDR'} || qx(hostname -I | awk '{print \$1}'),;
check_permissions(\%cloud, $ip_address);

	### Processing - Load metadata
my $dataDB	= $cloud{dataDB};
my %attr	=  -d $dataDB ?	read_init(  $dataDB . $dataID.'.init') :
				read_attrib($dataDB , $dataID,'Code_Name');
check_permissions(\%cloud, \%attr);
dump_json(\%attr)				if $format =~ m/^json$/i;		# Serve the json metadata
dump_init(\%attr)				if $format =~ m/^init$/i;		# Serve the original  attributes
dump_init(rims_cloud('UNH', $dataID, {cloudID=>$cloudID, format=>'cog'}))
						if $format =~ m/^cog_init$/i;		# Serve the cloud use attributes

	### Processing for data
my $dataSet	= new RIMS::DataSet(\%attr);
my($file_in,$b)	= $dataSet->dateLayer(parse_date($date,\%attr));

	### Creating the data output
if    ($format	=~ m/^cog$/i) {
  $tmp_file    .= '.tif';
  system "gdal_translate -q -of COG -co COMPRESS=LZW -co PREDICTOR=2 -co BLOCKSIZE=512 -b $b $file_in $tmp_file"; }
elsif ($original) {
 ($tmp_file	=  $file_in) =~ s/^\w+:(.+):.+$/$1/;
  $file_out	=  basename($tmp_file);
}
open (my $fh, "<$tmp_file") or die "Cannot open file: $!";
binmode( $fh );

	### Stream the output chunk by chunk to the browser
print header(-type => 'image/tiff', -attachment => $file_out);
my $buffer;
while (read($fh, $buffer, 4096)) { print $buffer; }
close($fh);
unlink <$tmp_file.*>	unless $original;		# Cleanup

exit;

#######################################################################
######################  Functions  ####################################

sub check_permissions
{
  my ($cloud, $ref)	= @_;

  if (ref $ref) {
    die "Access denied by DOI filter...\n" if $$cloud{DOI_Filter} && !$$ref{DOI}; }
  else {
    die "Access denied by allow IP filter...\n" unless grep $ref =~ m/^$_/, split(m/\s+/,$$cloud{IP_Allow});
    die "Access denied by deny  IP filter...\n" if     grep $ref =~ m/^$_/, split(m/\s+/,$$cloud{IP_Deny} );
} }

#######################################################################

sub parse_date			### Case of multiple bands in a file
{
  my ($date,$attr)	= @_;
  return $date	if $$attr{Bands} <= 1;

  if (	$$attr{Time_Series} =~ m/^daily(_clim)*\{/i) {			# Hourly
		$date =~ s/^(\d{4}-\d{2}-\d{2}).*$/$1\T01:00/;	}
  elsif($$attr{Time_Series} =~ m/^daily/i)   {				# Daily
		$date =~ s/^(\d{4}-\d{2}).*$/$1-01/;		}
  elsif($$attr{Time_Series} =~ m/^monthly/i) {				# Monthly
		$date =  $$attr{Start_Date}	unless			#   Case of bands > 12
		$date =~ s/^(\d{4}).*$/$1-01-00/;		}
  elsif($$attr{Time_Series} =~ m/^yearly/i)  {				# Yearly
		$date =  $$attr{Start_Date};			}
  else	{	$date =  '0000-00-00';				}	# Not a time series

  return $date;
}

#######################################################################

sub dump_init		### Modified from WBM.pm
{
  my $set  = dclone(shift);

		### List of parameters (keys)
  my @list = qw(Code_Name Data_Cube Project Time_Series Start_Date End_Date Legend_File Legend_Img Name Param_Name Var_Name Units Var_Scale Var_Offset Orig_Units Bands Shade_Default Processing Projection Round MetadataLink File_Path Citation DOI);

		### Make parameter string
  my $str = "{\n";					# Opening bracket of the hash string
  map { my $q	= isNumber($$set{$_})	? '' : $$set{$_}=~m/^\s*{/ ? '' : "'";
	my $tab	= length($_) > 7	? '' : "\t";
	$str   .= sprintf "%s\t$tab=> $q%s$q,\n", $_, $$set{$_}; } @list;
  $str  =~ s/( \w{1,5}) =>/$1\t\t=>/g;
  $str  =~ s/( \w+) =>/$1\t=>/g;
  $str  =~ s/,\n$/\n}\n/;				# Closing bracket of the hash string
		### Serve the request
  print header(-type => 'text/plain'),$str;
  exit;
}

sub isNumber
{
  my $num = shift();
  return defined($num) ? $num =~ m/^[-+]?\d+(?:\.\d*)?(?:[eE][-+]?\d+(?:\.\d*)?)?$/ : 0;
}

#######################################################################

sub tmp_file
{
  my $tmp_obj	= new File::Temp(TEMPLATE => 'file'.('X' x 10), DIR => '/dev/shm');
  my $tmp_file	= $tmp_obj->filename;	# Do not combine with the line above otherwise it will fail in forks
}

#######################################################################

sub report_err
{
  my ($msg,$v)	= @_;
      $msg	=~ s/\/net\S+/RIMS files or records/;
  print header(),"$msg\n" if $v && $v =~ m/yes/i;
}

#######################################################################

sub dump_json
{
  my $attr	= dclone(shift);
  my $proj_crs	= crs_to_Obj($$attr{Projection});
  my $prj_units	= Geo::GDAL::FFI::OSRIsGeographic($$proj_crs) ? 'Decimal degrees' : 'meters';
  my $extent	= get_extent(get_ref_file($attr), $$attr{Projection}, { MASK=>0} );
  my $date	= qx(date -u +"%Y-%m-%dT%H:%M:%SZ");	chomp $date;
  my $creator	= creator_json($$attr{Creator});
 map{$$attr{$_}	= 'Not provided in RIMS DB' unless $$attr{$_}} qw(License Sitation DOI MetadataLink);
     $$attr{Time_Series} = ts_name($$attr{Time_Series});
  
  my $meta	= <<END;
{
  "\@context": {
    "\@vocab": "https://schema.org/",
    "wbm": "https://gateway.openghm.org/terms/",
    "hsterms": "http://www.hydroshare.org/terms/"
  },
  "\@type": "Dataset",
  "core_metadata": {
    "id": "$$attr{Code_Name}",
    "title": "$$attr{Name}",
    "description": "A dataset used for WBM simulations",
    "variableName": "$$attr{Var_Name}",
    "unitText" : "$$attr{Orig_Units}",
    "year_published": null,
    "doi": null,
    "creator": $creator,
    "citation": "$$attr{Sitation}",
    "doi": "$$attr{DOI}",
    "url": "$$attr{MetadataLink}",
    "license": "$$attr{License}",
    "keywords": [
      "Water Balance Model",
      "Global Hydrologic Model",
      "global"
    ]
  },
  "extended_metadata": {
    "spatialResolution": "$$extent{cellsize} $prj_units",
    "spatialCoverage": {
      "\@type": "GeoShape",
      "box": "$$extent{xllcorner} $$extent{yllcorner} $$extent{xurcorner} $$extent{yurcorner} ",
      "type": "box",
      "hsterms:northlimit": $$extent{yurcorner},
      "hsterms:southlimit": $$extent{yllcorner},
      "hsterms:eastlimit":  $$extent{xllcorner},
      "hsterms:westlimit":  $$extent{xurcorner},
      "hsterms:units":      "$prj_units",
      "hsterms:projection": "$$attr{Projection}"
    },
    "temporalResolution": "$$attr{Time_Series}",
    "temporalCoverage": "$$attr{Start_Date}/$$attr{End_Date}",
  },
  "admin_metadata": {
    "generated_at": null,
    "last_updated": "$date",
    "schema_identifier": "https://schema.org/Dataset",
    "metadata_standard": "HydroShare-WBM-Hybrid (Simulation)",
    "metadata_version": "1.0.0",
    "conforms_to": [
      "https://schema.org/Dataset",
      "http://www.hydroshare.org/terms/CompositeResource"
    ],
    "application_context": "OpenGHM Scientific Gateway"
  }
}
END
		### Serve the request
  print header(-type => 'application/json'),$meta;
  exit;
}

#######################################################################

sub creator_json
{
  my $str	= shift;
  return '"Not provided in RIMS DB"' unless $str;

  my @json	= '';
  foreach my $creator (split m/\s*,\s*/, $str) {
    my $json   = $creator =~ m/(.+)\(/   ? "\t{\t \"\@type\": \"Person\",\n\t \"name\": \"$1\"," : '';
       $json  .= $creator =~ m/\((.+)\)/ ? "\n\t \"email\": \"$1\"\n\t}" : '';
    push @json, $json;
  }

  return scalar(@json) ? '['.join(",\n",@json).'    ]' : '"Not provided in RIMS DB"';
}

#######################################################################
